import SqueakMacCore

// A Pond from scratch: the daemon owns the folder layout (~/squeak/<pond>/main), so this Mac only asks for it and keeps the path the
// daemon answers. The New pond page's blank case calls this through `ProjectActions.addBlank`.

extension AppModel {
    func nativeCreateBlankPond(name: String) async -> (NativeProject?, String?) {
        if demoMode { return (nil, "Demo data: no pond is made.") }
        do { return (try await nativeHost.createBlankPond(name: name), nil) }
        catch let e as NativeHostError { return (nil, e.reason) }
        catch { return (nil, "Squeak couldn\u{2019}t make that pond.") }
    }
}
