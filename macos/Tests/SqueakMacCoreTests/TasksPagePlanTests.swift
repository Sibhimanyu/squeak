import Foundation
import Testing

@testable import SqueakMacCore

/// The daemon's `{ tasksView }` as it answers (src/native/tasks-view.ts), decoded and mapped to rows. The Mac keeps the daemon's
/// order and words; these tests pin that nothing is re-sorted or re-worded here.
@Suite struct TasksPagePlanTests {
    private let json = #"""
    {"tasksView":{
      "ducks":[
        {"sessionId":"s-roti","name":"Roti","state":"needsYou","taskTitle":"Publish the 2.49.1 Pages","nowLine":"waiting for your OK","since":1000},
        {"sessionId":"s-kiwi","name":"Kiwi","state":"working","taskTitle":"Fix relay 429 retries","nowLine":"now: editing relay/retry.ts","steps":{"done":3,"total":5},"since":2000},
        {"sessionId":"s-pip","name":"Pip","state":"idle","since":3000},
        {"name":"no session id is dropped","state":"idle","since":1}
      ],
      "lanes":{
        "needsYou":[
          {"taskId":"b","title":"Which retry budget?","duck":{"sessionId":"s-kiwi","name":"Kiwi"},"state":"needsYou","line":"A · 3 tries   B · 5 tries (recommended)","at":5000,
           "ask":{"taskId":"b","requestId":"q1","kind":"question","options":[{"key":"A","label":"3 tries"},{"key":"B","label":"5 tries","recommended":true}]}},
          {"taskId":"a","title":"Publish","duck":{"sessionId":"s-roti","name":"Roti"},"state":"needsYou","line":"Roti wants to push","at":4000,
           "ask":{"taskId":"a","requestId":"r1","kind":"approval","options":[]}}
        ],
        "working":[
          {"taskId":"w","title":"Fix relay","state":"working","line":"3 of 5 steps","at":1500,"steps":{"done":3,"total":5}},
          {"taskId":"n","title":"Tidy","state":"waiting","line":"The router will give it to a free Duck.","at":1600}
        ],
        "done":[
          {"taskId":"d1","title":"One","state":"done","line":"Done · PR #898","at":9,"pr":{"number":898,"url":"u","state":"merged"}},
          {"taskId":"d2","title":"Two","state":"done","line":"Done","at":8},
          {"taskId":"d3","title":"Three","state":"done","line":"Done","at":7},
          {"taskId":"d4","title":"Four","state":"done","line":"Done","at":6}
        ]},
      "summary":"2 need you · 2 working · 4 done today","headline":"2 need you"}}
    """#

    private func view() throws -> HostTasksView { try JSONDecoder().decode(HostTasksView.self, from: Data(json.utf8)) }

    @Test func decodesTheRouteAnswerAndDropsADuckWithoutAChat() throws {
        let v = try view()
        #expect(v.ducks.map(\.name) == ["Roti", "Kiwi", "Pip"])
        #expect(v.ducks[1].steps == HostTasksSteps(done: 3, total: 5))
        #expect(v.ducks[1].since == Date(timeIntervalSince1970: 2))
        #expect(v.lanes.needsYou[0].ask?.options.map(\.label) == ["3 tries", "5 tries"])
        #expect(v.lanes.needsYou[0].ask?.options[1].recommended == true)
        #expect(v.lanes.needsYou[1].ask?.kind == .approval)
        #expect(v.lanes.working[1].state == .waiting)
        #expect(v.lanes.done[0].pr?.number == 898)
        #expect(v.summary == "2 need you · 2 working · 4 done today" && v.headline == "2 need you")
    }

    @Test func aNewerHostThatAddsKeysOrAnOlderOneThatOmitsThemStillDecodes() throws {
        let v = try JSONDecoder().decode(HostTasksView.self, from: Data(#"{"tasksView":{"future":1}}"#.utf8))
        #expect(v.ducks.isEmpty && v.lanes.working.isEmpty && v.summary.isEmpty)
        #expect(TasksPagePlan(v).isEmpty)
    }

    @Test func theRowsKeepTheDaemonsOrderAndWords() throws {
        let plan = TasksPagePlan(try view())
        #expect(plan.strip.map(\.name) == ["Roti", "Kiwi", "Pip"])
        #expect(plan.strip[1].progress == TasksPagePlan.Progress(fraction: 0.6, label: "3 of 5"))
        #expect(plan.strip[1].nowLine == "now: editing relay/retry.ts")
        #expect(plan.strip[2].progress == nil)
        #expect(plan.groups.map(\.lane) == [.needsYou, .working, .done])
        // The daemon put "b" above "a": the plan does not re-sort by title or age.
        #expect(plan.groups[0].cards.map(\.taskId) == ["b", "a"])
        #expect(plan.groups[0].cards[0].line == "A · 3 tries   B · 5 tries (recommended)")
        #expect(plan.groups[0].cards[0].duckSessionId == "s-kiwi")
        #expect(plan.groups[1].cards[1].duckSessionId == nil)
        #expect(plan.summary == "2 need you · 2 working · 4 done today")
    }

    @Test func doneShowsItsFirstTwoUntilShowIsPressed() throws {
        let v = try view()
        let collapsed = TasksPagePlan(v).groups[2]
        #expect(collapsed.count == 4 && collapsed.cards.map(\.taskId) == ["d1", "d2"] && collapsed.hidden == 2)
        let all = TasksPagePlan(v, showAllDone: true).groups[2]
        #expect(all.cards.count == 4 && all.hidden == 0)
    }

    @Test func agesAreShort() {
        let now = Date(timeIntervalSince1970: 100_000)
        #expect(TasksPagePlan.age(now.addingTimeInterval(-20), now: now) == "now")
        #expect(TasksPagePlan.age(now.addingTimeInterval(-4 * 60), now: now) == "4m")
        #expect(TasksPagePlan.age(now.addingTimeInterval(-2 * 3600), now: now) == "2h")
        #expect(TasksPagePlan.age(now.addingTimeInterval(-3 * 86_400), now: now) == "3d")
        #expect(TasksPagePlan.age(now.addingTimeInterval(60), now: now) == "now")
    }
}
