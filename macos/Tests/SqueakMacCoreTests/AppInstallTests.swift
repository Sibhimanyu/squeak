import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct AppInstallTests {

    @Test func writesAtomicallyWith0600AndOverwrites() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "appinstall-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        try AppInstall.write(appPath: "/A.app", bundleId: "com.squeak.mac", version: "1", supportDir: dir)
        try AppInstall.write(appPath: "/B.app", bundleId: "com.squeak.mac", version: "2", supportDir: dir)
        let file = dir.appending(path: "app-install.json")
        let o = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        #expect(o["appPath"] as? String == "/B.app")
        let perms = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int
        #expect(perms == 0o600)
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).count == 1)
    }

}
