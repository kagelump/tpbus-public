import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

// The journey's Live Activity (design review v2): the same drawing as the app's journey bar. The get-off stop, the stops left in
// large type (the same number on every surface), a stop line with the bus carrying the route number, and the next stop with the rough
// minutes small beside it. Words only where the drawing can't say it; VoiceOver reads the whole line as one sentence
// (RideLiveActivityCopy.label).

private enum JourneyColor {
    /// The line travelled, the bus outline and the get-off ring: brown on light, a lighter orange on dark (the Dynamic Island is dark).
    static let done = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.91, green: 0.62, blue: 0.40, alpha: 1)
        : UIColor(red: 0.62, green: 0.33, blue: 0.15, alpha: 1) })
    /// The line still to go.
    static let todo = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(white: 1, alpha: 0.28)
        : UIColor(red: 0.89, green: 0.85, blue: 0.80, alpha: 1) })
    /// Inside the bus and the get-off ring.
    static let fill = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.24, green: 0.17, blue: 0.12, alpha: 1)
        : UIColor(red: 1.0, green: 0.95, blue: 0.85, alpha: 1) })
}

@main
struct RideReminderWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RideLiveActivityAttributes.self) { context in
            JourneyView(copy: makeCopy(context), route: context.attributes.route)
                .padding(16)
                .activityBackgroundTint(Color(uiColor: .secondarySystemBackground))
                .widgetURL(RideLiveActivityLink.url(for: context.attributes.session))
        } dynamicIsland: { context in
            let copy = makeCopy(context)
            let route = context.attributes.route
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    // The stop name is the point of the card: a long one moves below the camera rather than truncating beside it.
                    Text(copy.state.destination)
                        .font(.headline)
                        .lineLimit(2)
                        .padding(.leading, 4)
                        .dynamicIsland(verticalPlacement: .belowIfTooWide)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if copy.big {
                        Headline(copy: copy)
                            .padding(.trailing, 4)
                    } else {
                        BusPill(route: route, compact: false)
                            .padding(.trailing, 4)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 4) {
                        if let line = copy.line, copy.big || line.alert { StopLine(line: line, route: route).frame(height: 28) }
                        if !copy.big {
                            Text(copy.headline)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(JourneyColor.done)
                                .lineLimit(2)
                        }
                        Caption(copy: copy)
                    }
                    .padding(.horizontal, 4)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(copy.label))
                }
            } compactLeading: {
                BusPill(route: route, compact: true)
                    .accessibilityLabel(Text(copy.text("路線", "Route") + " " + route))
            } compactTrailing: {
                if let stops = copy.stops, let progress = copy.compactProgress {
                    Text(progress)
                        .monospacedDigit()
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .accessibilityLabel(Text(copy.remaining(stops)))
                } else {
                    Image(systemName: copy.state.phase == .alerted ? "bell.badge.fill" : copy.state.phase == .ended ? "bell.slash" : "bell")
                        .foregroundStyle(JourneyColor.done)
                        .accessibilityLabel(Text(copy.detail))
                }
            } minimal: {
                Image(systemName: copy.state.phase == .alerted ? "bell.badge.fill" : copy.state.phase == .ended ? "bell.slash" : "bus.fill")
                    .foregroundStyle(JourneyColor.done)
                    .accessibilityLabel(Text(copy.label))
            }
            .widgetURL(RideLiveActivityLink.url(for: context.attributes.session))
        }
    }

    private func makeCopy(_ context: ActivityViewContext<RideLiveActivityAttributes>) -> RideLiveActivityCopy {
        RideLiveActivityCopy(state: context.state, isStale: context.isStale, chinese: context.attributes.chinese)
    }
}

/// The Lock Screen (and banner) presentation.
private struct JourneyView: View {
    let copy: RideLiveActivityCopy
    let route: String

    var body: some View {
        // As the journey bar: progress puts the number beside the stop and draws the line; otherwise the state is in words under the
        // stop name, and the line is drawn only for the alert (the get-off ring doubled).
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if copy.line == nil { BusPill(route: route, compact: false) }
                Text(copy.state.destination)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if copy.big { Headline(copy: copy) }
            }
            if let line = copy.line, copy.big || line.alert { StopLine(line: line, route: route).frame(height: 30) }
            if !copy.big {
                Text(copy.headline)
                    .font(copy.state.phase == .alerted ? .title3.weight(.heavy) : .subheadline.weight(.semibold))
                    .foregroundStyle(JourneyColor.done)
                    .lineLimit(2)
            }
            Caption(copy: copy)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(copy.label))
    }
}

/// Under the line while progress is fresh: the next stop (or, on a long last leg, when the alert comes), and the rough minutes small at the right.
private struct Caption: View {
    let copy: RideLiveActivityCopy

    var body: some View {
        if let note = copy.nextStopName ?? copy.alertNote ?? (copy.eta == nil ? nil : "") {
            HStack(spacing: 8) {
                Text(note).lineLimit(1)
                Spacer(minLength: 0)
                if let eta = copy.eta { Text(eta).monospacedDigit().lineLimit(1).layoutPriority(1) }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }
}

/// The stops left in large type, beside the stop name while progress is fresh.
private struct Headline: View {
    let copy: RideLiveActivityCopy

    var body: some View {
        Text(copy.headline)
            .font(.title2.weight(.heavy).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.7)
    }
}

/// The bus carrying its route number.
private struct BusPill: View {
    let route: String
    let compact: Bool

    var body: some View {
        Text(route)
            .font(.system(size: compact ? 12 : 13, weight: .heavy))
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .padding(.horizontal, 6)
            .frame(minWidth: compact ? 26 : 32, minHeight: compact ? 18 : 22)
            .background(RoundedRectangle(cornerRadius: 6).fill(JourneyColor.fill))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(JourneyColor.done, lineWidth: 2))
            .foregroundStyle(Color.primary)
    }
}

/// The last stop passed, the bus between it and the next stop, the stops ahead and the get-off ring (ui/journey-bar.ts journeyLineSvg).
private struct StopLine: View {
    let line: RideStopLine
    let route: String

    var body: some View {
        GeometryReader { geo in
            let layout = Layout(line: line, route: route, width: geo.size.width)
            let y = geo.size.height / 2
            ZStack(alignment: .topLeading) {
                ForEach(layout.segments.indices, id: \.self) { i in
                    let segment = layout.segments[i]
                    Path { path in
                        path.move(to: CGPoint(x: segment.from, y: y))
                        path.addLine(to: CGPoint(x: segment.to, y: y))
                    }
                    .stroke(segment.done ? JourneyColor.done : JourneyColor.todo,
                            style: StrokeStyle(lineWidth: 5, lineCap: .round, dash: segment.dashed ? [2, 6] : []))
                }
                ForEach(layout.dots.indices, id: \.self) { i in
                    let dot = layout.dots[i]
                    Circle()
                        .fill(dot.done ? JourneyColor.done : JourneyColor.todo)
                        .frame(width: 8, height: 8)
                        .position(x: dot.x, y: y)
                }
                if line.alert {
                    Circle().stroke(JourneyColor.done.opacity(0.4), lineWidth: 2).frame(width: 24, height: 24).position(x: layout.end, y: y)
                }
                Circle().fill(JourneyColor.fill).frame(width: 15, height: 15).position(x: layout.end, y: y)
                Circle().stroke(JourneyColor.done, lineWidth: 3).frame(width: 15, height: 15).position(x: layout.end, y: y)
                if let bus = layout.bus {
                    BusPill(route: route, compact: false).position(x: bus, y: y)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private struct Layout {
        struct Segment { let from: CGFloat; let to: CGFloat; let done: Bool; let dashed: Bool }
        struct Dot { let x: CGFloat; let done: Bool }
        var segments: [Segment] = []
        var dots: [Dot] = []
        var end: CGFloat = 0
        var bus: CGFloat?

        init(line: RideStopLine, route: String, width: CGFloat) {
            let x0: CGFloat = 10, x1 = width - 10
            let count = (line.passed ? 1 : 0) + line.ahead
            let step = count > 1 ? (x1 - x0) / CGFloat(count - 1) : 0
            let xs = (0..<count).map { count > 1 ? x0 + CGFloat($0) * step : x1 }
            end = xs.last ?? x1
            let start = line.passed ? xs[0] : x0
            let next = xs.count > (line.passed ? 1 : 0) ? xs[line.passed ? 1 : 0] : x1
            let busWidth = max(32, 12 + CGFloat(route.count) * 8)
            let busX = line.bus.map { start + (next - start) * CGFloat($0) }
            bus = busX.map { min(max($0, x0 + busWidth / 2 - 6), x1 - busWidth / 2) }
            let doneTo = busX ?? (line.alert ? end : start)
            let gapAt = line.hidden > 0 ? xs.count - 2 : -1
            if count == 1 { segments.append(Segment(from: x0, to: x1, done: false, dashed: false)) }
            for i in 0..<max(0, xs.count - 1) {
                let a = xs[i], b = xs[i + 1], dashed = i == gapAt
                if doneTo >= b { segments.append(Segment(from: a, to: b, done: true, dashed: dashed)) }
                else if doneTo <= a { segments.append(Segment(from: a, to: b, done: false, dashed: dashed)) }
                else {
                    segments.append(Segment(from: a, to: doneTo, done: true, dashed: dashed))
                    segments.append(Segment(from: doneTo, to: b, done: false, dashed: dashed))
                }
            }
            for x in xs.dropLast() where busX.map({ abs(x - $0) > busWidth / 2 + 2 }) ?? true {
                dots.append(Dot(x: x, done: busX.map { x <= $0 } ?? line.alert))
            }
        }
    }
}
