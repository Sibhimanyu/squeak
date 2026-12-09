import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct PondIconResolverTests {
    @Test func customBeatsRepositoryBeatsLetter() {
        #expect(PondIconResolver.source(custom: true, repository: true) == .custom)
        #expect(PondIconResolver.source(custom: false, repository: true) == .repository)
        #expect(PondIconResolver.source(custom: false, repository: false) == .letter)
    }

}
