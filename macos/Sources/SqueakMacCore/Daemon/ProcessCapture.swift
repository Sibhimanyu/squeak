import Foundation

/// A value that can be handed to a continuation once, whoever gets there first (exit, deadline, launch failure).
final class ResumeOnce<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?
    private var early: T?
    private var done = false

    /// Hands the value over. False when something already did.
    @discardableResult func finish(_ value: T) -> Bool {
        lock.lock()
        if done { lock.unlock(); return false }
        done = true
        let c = continuation
        if c == nil { early = value }
        lock.unlock()
        c?.resume(returning: value)
        return true
    }

    func wait() async -> T {
        await withCheckedContinuation { (c: CheckedContinuation<T, Never>) in
            lock.lock()
            if done, let v = early { lock.unlock(); c.resume(returning: v); return }
            continuation = c
            lock.unlock()
        }
    }
}

struct CapturedRun: Sendable, Equatable {
    var exit: Int32?
    var signal: Int32?
    var timedOut: Bool
    var output: String
    /// Seconds from the call to the answer, measured where the answer is made: a caller whose own task was held up
    /// (a busy cooperative pool) still learns how long the run took.
    var elapsed: Double = 0
}

enum ProcessCapture {
    /// Runs a program and keeps what it prints. The program leads its own process group, so the deadline reaches its
    /// children too: after `timeout` seconds the group is terminated, `grace` seconds later killed, and the answer is
    /// given (timedOut) with what was collected, without waiting for the pipe to close. A grandchild that holds the
    /// pipe, or an exec that macOS or security software holds open, never delays the answer.
    ///
    /// Nothing here waits on Dispatch's shared pool: a busy app (or test run) can have every pool thread blocked, and
    /// a deadline that waits for one is no deadline. Each run has three threads of its own (launch and reap, read,
    /// deadline) and they all end with the run.
    static func run(_ path: String, _ args: [String], timeout: Double, grace: Double = 2) async -> CapturedRun {
        let once = ResumeOnce<CapturedRun>()
        let began = Date()
        let state = CaptureState()
        var fds: [Int32] = [0, 0]
        var wake: [Int32] = [0, 0]
        guard pipe(&fds) == 0 else {
            return CapturedRun(exit: nil, signal: nil, timedOut: false, output: String(cString: strerror(errno)))
        }
        guard pipe(&wake) == 0 else {
            close(fds[0]); close(fds[1])
            return CapturedRun(exit: nil, signal: nil, timedOut: false, output: String(cString: strerror(errno)))
        }
        let readFD = fds[0], writeFD = fds[1], wakeRead = wake[0], wakeWrite = wake[1]
        for fd in [readFD, writeFD, wakeRead, wakeWrite] { _ = fcntl(fd, F_SETFD, FD_CLOEXEC) }
        _ = fcntl(readFD, F_SETFL, fcntl(readFD, F_GETFL) | O_NONBLOCK)
        let finished = DispatchSemaphore(value: 0)

        // The reader owns the two descriptors it polls and closes them when the answer wakes it.
        let reader = Thread {
            var open = true
            while true {
                var polled = [pollfd(fd: wakeRead, events: Int16(POLLIN), revents: 0),
                              pollfd(fd: open ? readFD : -1, events: Int16(POLLIN), revents: 0)]
                let n = poll(&polled, 2, -1)
                if n < 0 && errno == EINTR { continue }
                if n < 0 || polled[0].revents != 0 { break }
                if polled[1].revents != 0, !state.drainIfOpen(readFD) { open = false }
            }
            close(readFD)
            close(wakeRead)
        }
        reader.name = "squeak.processcapture.read"
        reader.start()

        /// Answers once: takes what is already in the pipe, stops the reader (it closes the read end), hands the value
        /// over. Runs on whichever thread got there first; none of them is a pool thread.
        func answer(exit: Int32?, signal: Int32?, timedOut: Bool) {
            state.drainAndClose(readFD)
            guard once.finish(CapturedRun(exit: exit, signal: signal, timedOut: timedOut, output: state.string,
                                              elapsed: Date().timeIntervalSince(began))) else {
                return
            }
            var one: UInt8 = 1
            _ = write(wakeWrite, &one, 1)
            close(wakeWrite)
            finished.signal()
        }

        // Launching can itself block on a held exec, and waiting blocks until the process is gone.
        let launcher = Thread {
            let pid = spawnLeader(path, args, writeFD: writeFD)
            close(writeFD)
            guard pid > 0 else {
                answer(exit: nil, signal: nil, timedOut: false)
                return
            }
            state.pid = pid
            // The deadline passed while the launch was held: nothing may outlive it.
            if once.isDone || state.timedOut { kill(-pid, SIGKILL) }
            var status: Int32 = 0
            while waitpid(pid, &status, 0) < 0 && errno == EINTR {}
            let signalled = (status & 0x7f) != 0
            let t = state.timedOut
            answer(exit: signalled ? nil : (status >> 8) & 0xff,
                   signal: signalled && !t ? status & 0x7f : nil, timedOut: t)
        }
        launcher.name = "squeak.processcapture.launch"
        launcher.start()

        let deadline = Thread {
            if finished.wait(timeout: .now() + timeout) == .success { return }
            state.timedOut = true
            if state.pid > 0 { kill(-state.pid, SIGTERM) }
            _ = finished.wait(timeout: .now() + grace)
            // Also when the leader already left: a child that ignored the stop must not outlive the deadline.
            if state.pid > 0 { kill(-state.pid, SIGKILL) }
            if finished.wait(timeout: .now() + 0.5) == .success { return }
            // The system never reported the process gone: the answer still comes.
            answer(exit: nil, signal: nil, timedOut: true)
        }
        deadline.name = "squeak.processcapture.deadline"
        deadline.start()
        return await once.wait()
    }

    /// Starts the program as the leader of a new process group, stdout and stderr on `writeFD`, stdin on /dev/null.
    /// Returns its pid, or 0 when it could not start.
    private static func spawnLeader(_ path: String, _ args: [String], writeFD: Int32) -> pid_t {
        var actions: posix_spawn_file_actions_t?
        var attr: posix_spawnattr_t?
        posix_spawn_file_actions_init(&actions)
        posix_spawnattr_init(&attr)
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attr) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, writeFD, 1)
        posix_spawn_file_actions_adddup2(&actions, writeFD, 2)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETPGROUP))
        posix_spawnattr_setpgroup(&attr, 0)
        var argv: [UnsafeMutablePointer<CChar>?] = ([path] + args).map { strdup($0) } + [nil]
        defer { argv.forEach { free($0) } }
        var envp: [UnsafeMutablePointer<CChar>?] = ProcessInfo.processInfo.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { envp.forEach { free($0) } }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, path, &actions, &attr, argv, envp)
        return rc == 0 ? pid : 0
    }
}

/// What a run has collected so far, shared by its threads.
private final class CaptureState: @unchecked Sendable {
    private let lock = NSLock()
    private var data = Data()
    private var _pid: pid_t = 0
    private var _timedOut = false
    private var closed = false
    var pid: pid_t {
        get { lock.lock(); defer { lock.unlock() }; return _pid }
        set { lock.lock(); _pid = newValue; lock.unlock() }
    }
    var timedOut: Bool {
        get { lock.lock(); defer { lock.unlock() }; return _timedOut }
        set { lock.lock(); _timedOut = newValue; lock.unlock() }
    }
    var string: String { lock.lock(); defer { lock.unlock() }; return String(decoding: data, as: UTF8.self) }

    /// Reads what is there unless the run already answered. False at end of file or on an error: nothing more will come.
    func drainIfOpen(_ fd: Int32) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return closed ? false : drainLocked(fd)
    }

    /// The final read before the answer; nothing reads the descriptor afterwards.
    func drainAndClose(_ fd: Int32) {
        lock.lock(); defer { lock.unlock() }
        if !closed { _ = drainLocked(fd); closed = true }
    }

    private func drainLocked(_ fd: Int32) -> Bool {
        var chunk = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(fd, &chunk, chunk.count)
            if n > 0 {
                data.append(chunk, count: n)
            } else if n == 0 {
                return false
            } else if errno == EINTR {
                continue
            } else {
                return errno == EAGAIN
            }
        }
    }
}

extension ResumeOnce {
    var isDone: Bool { lock.lock(); defer { lock.unlock() }; return done }
}
