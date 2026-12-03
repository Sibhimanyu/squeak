/**
 * One queue for every git process the host starts. On a Mac with endpoint security each spawn costs tens of
 * milliseconds of CPU, so a burst (a Pond page, a dozen chats polling) must wait its turn instead of fanning out into
 * dozens of processes. At most `cap` run at once; the rest start in order as slots free up.
 */
export class SpawnQueue {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  /** Tasks started since creation: what "git spawns per minute" is measured from. */
  started = 0;
  /** The most that ever ran together (a test asserts it never passes the cap). */
  maxRunning = 0;

  constructor(readonly cap: number) {}

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.cap) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running += 1;
    // A slot handed over by a finishing task is already counted in `running`.
    this.started += 1;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}

/** Git processes at once, host-wide. */
export const GIT_SPAWN_CAP = 4;
export const gitSpawnQueue = new SpawnQueue(GIT_SPAWN_CAP);
