import Foundation
import XCTest
@testable import SqueakCore

final class MacRegistryTests: XCTestCase {
    final class Memory: SecretStore {
        var items: [String: Data] = [:]
        func load(account: String) -> Data? { items[account] }
        func save(_ data: Data, account: String) { items[account] = data }
        func delete(account: String) { items[account] = nil }
    }

    private func pairing(_ channel: String, name: String) -> PairingPayload {
        PairingPayload(v: 1, p: "", c: channel, k: Data(repeating: 7, count: 32).base64EncodedString(), n: name,
                       cu: "https://relay.example.com", ck: nil)
    }

    private let studio = String(repeating: "S", count: 22)
    private let laptop = String(repeating: "L", count: 22)
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    // MARK: migration




    func testNothingStoredIsEmptyAndHalfAnItemIsNotAMac() throws {
        let memory = Memory()
        XCTAssertTrue(MacRegistryStore(secrets: memory).load().isEmpty)
        memory.items["pairing"] = try JSONEncoder().encode(pairing(studio, name: "Studio"))   // no device id
        XCTAssertTrue(MacRegistryStore(secrets: memory).load().isEmpty)
        memory.items["macs"] = Data("not json".utf8)
        let before = memory.items["macs"]
        XCTAssertTrue(MacRegistryStore(secrets: memory).load().isEmpty)
        XCTAssertEqual(memory.items["macs"], before, "an unreadable list is never overwritten")
    }

    func testRoundTripAndWipe() throws {
        let memory = Memory()
        let store = MacRegistryStore(secrets: memory)
        var registry = MacRegistry()
        registry.upsert(MacEntry(pairing: pairing(studio, name: "Studio"), deviceId: "a", approved: true))
        registry.upsert(MacEntry(pairing: pairing(laptop, name: "Laptop"), deviceId: "b", approved: true), makeActive: false)
        store.save(registry)
        XCTAssertEqual(store.load(), registry)
        store.wipe()
        XCTAssertTrue(store.load().isEmpty)
    }

    // MARK: several Macs

    func testSwitchingKeepsEachMacsOwnState() {
        var registry = MacRegistry()
        var studioEntry = MacEntry(pairing: pairing(studio, name: "Studio"), deviceId: "a", approved: true)
        studioEntry.lastSeen = t0
        registry.upsert(studioEntry)
        registry.upsert(MacEntry(pairing: pairing(laptop, name: "Laptop"), deviceId: "b", approved: true))
        XCTAssertEqual(registry.activeId, laptop)

        XCTAssertTrue(registry.activate(studio))
        XCTAssertEqual(registry.active?.deviceId, "a")
        XCTAssertEqual(registry.active?.lastSeen, t0)
        XCTAssertTrue(registry.activate(laptop))
        XCTAssertEqual(registry.active?.deviceId, "b")
        XCTAssertNil(registry.active?.lastSeen)
        XCTAssertFalse(registry.activate("unknown"))
        XCTAssertEqual(registry.activeId, laptop)

        // Each Mac has its own cache files.
        let keys = registry.entries.map(\.cacheKey)
        XCTAssertEqual(Set(keys).count, 2)
        XCTAssertFalse(keys.contains { $0 == nil })
    }

    func testReAddingAMacKeepsItsCacheAndHistory() {
        var registry = MacRegistry()
        var first = MacEntry(pairing: pairing(studio, name: "Studio"), deviceId: "a", approved: true)
        first.cacheKey = nil
        first.lastSeen = t0
        registry.upsert(first)
        let again = MacEntry(pairing: pairing(studio, name: "Studio 2"), deviceId: "z", approved: true)
        registry.upsert(again)
        XCTAssertEqual(registry.entries.count, 1)
        XCTAssertEqual(registry.active?.deviceId, "z")
        XCTAssertEqual(registry.active?.name, "Studio 2")
        XCTAssertEqual(registry.active?.cacheKey, first.cacheKey)
        XCTAssertEqual(registry.active?.lastSeen, t0)
    }

    func testRemovingTheOpenMacOpensTheNextAndTheLastLeavesNone() {
        var registry = MacRegistry()
        registry.upsert(MacEntry(pairing: pairing(studio, name: "Studio"), deviceId: "a", approved: true))
        registry.upsert(MacEntry(pairing: pairing(laptop, name: "Laptop"), deviceId: "b", approved: true))
        registry.remove(laptop)
        XCTAssertEqual(registry.activeId, studio)
        registry.remove(studio)
        XCTAssertNil(registry.activeId)
        XCTAssertTrue(registry.isEmpty)
    }


    // MARK: the list



    func testRowsMergeTheAccountWithWhatThePhoneHolds() {
        var registry = MacRegistry()
        var held = MacEntry(pairing: pairing(studio, name: "Studio"), deviceId: "a", approved: true)
        held.lastSeen = t0.addingTimeInterval(-10)
        registry.upsert(held)
        // A QR-paired Mac the account does not list.
        registry.upsert(MacEntry(pairing: pairing("Q" + String(repeating: "q", count: 21), name: "Old Mac"), deviceId: "q", approved: true), makeActive: false)
        let account = [
            AccountMac(macId: studio, name: "Studio"),
            AccountMac(macId: laptop, name: "Laptop", lastSeenAt: t0.addingTimeInterval(-600), requiresApproval: true),
        ]
        let rows = MacList.rows(account: account, registry: registry, now: t0)
        XCTAssertEqual(rows.map(\.name), ["Studio", "Laptop", "Old Mac"])
        XCTAssertEqual(rows[0].presence, .online)
        XCTAssertTrue(rows[0].held && rows[0].isActive)
        XCTAssertEqual(rows[1].presence, .asleep(since: t0.addingTimeInterval(-600)))
        XCTAssertFalse(rows[1].held)
        XCTAssertTrue(rows[1].requiresApproval)
        XCTAssertEqual(rows[2].presence, .unknown)
        XCTAssertTrue(rows[2].held)
    }


    // MARK: the signed-out screen


}
