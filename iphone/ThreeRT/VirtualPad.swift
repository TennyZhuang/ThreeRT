import UIKit

// An on-screen controller for the titles a phone cannot otherwise play by touch: desktop pages that aim with the
// mouse (the catalog's controls.aim "relative": Lockdown), which the handhelds play with their own buttons. It sends
// what a controller sends ("axis", "button"), which the page's controller mapping (android/catalog/controls.ts) turns
// into the title's keys and mouse, so the title plays in its gamepad scheme exactly as on a handheld.
//
// Two floating sticks (left: move, right: aim) start where a thumb lands; buttons carry the guide's words. A quick tap
// inside a stick's area is passed on to the page, so menus stay tappable. Hidden while a real controller is connected.

/// One button: the controller's name for it, its place from the bottom right (or, `top`, the top right) in points,
/// its size, its word.
private struct PadButton {
    let code: String
    let glyph: String
    let at: CGPoint
    let size: CGFloat
    var label: String
    var top = false
}

final class VirtualPad: UIView {
    var onAxes: (([Float]) -> Void)?
    var onButton: ((String, Bool) -> Void)?
    /// A tap in a stick's area, in this view's coordinates.
    var onTap: ((CGPoint) -> Void)?

    private var buttons: [PadButton]
    private var buttonViews: [String: UILabel] = [:]
    private var pressed: [ObjectIdentifier: String] = [:]
    private struct Stick { let touch: ObjectIdentifier; let origin: CGPoint; var at: CGPoint; let began: TimeInterval; var moved: CGFloat }
    private var left: Stick?
    private var right: Stick?
    private let leftBase = UIView(), leftKnob = UIView(), rightBase = UIView(), rightKnob = UIView()
    private let leftHint = UILabel(), rightHint = UILabel()
    private let radius: CGFloat = 56

    /// `guide`: the catalog entry's guide rows ([controls, action]) for the buttons' words.
    init(guide: [[String]]) {
        var words: [String: String] = [:]
        for row in guide where row.count == 2 {
            let names = row[0].components(separatedBy: " / "), actions = row[1].components(separatedBy: " / ")
            for (i, name) in names.enumerated() {
                let action = actions[min(i, actions.count - 1)]
                words[name.trimmingCharacters(in: .whitespaces).uppercased()] = VirtualPad.word(action)
            }
        }
        func word(_ glyph: String) -> String { words[glyph] ?? "" }
        buttons = [
            PadButton(code: "r2", glyph: "RT", at: CGPoint(x: 150, y: 132), size: 78, label: word("RT")),
            PadButton(code: "l2", glyph: "LT", at: CGPoint(x: 72, y: 214), size: 54, label: word("LT")),
            PadButton(code: "a", glyph: "A", at: CGPoint(x: 56, y: 52), size: 60, label: word("A")),
            PadButton(code: "x", glyph: "X", at: CGPoint(x: 132, y: 40), size: 50, label: word("X")),
            PadButton(code: "y", glyph: "Y", at: CGPoint(x: 60, y: 132), size: 50, label: word("Y")),
            PadButton(code: "r1", glyph: "RB", at: CGPoint(x: 224, y: 40), size: 42, label: word("RB")),
            PadButton(code: "l1", glyph: "LB", at: CGPoint(x: 236, y: 196), size: 42, label: word("LB")),
            PadButton(code: "start", glyph: "☰", at: CGPoint(x: 24, y: 34), size: 40, label: word("START"), top: true),
            PadButton(code: "b", glyph: "B", at: CGPoint(x: 76, y: 34), size: 40, label: word("B"), top: true),
        ]
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
        backgroundColor = .clear
        for (base, knob, hint, text) in [(leftBase, leftKnob, leftHint, VirtualPad.word(words["LEFT STICK"] ?? "Move")),
                                         (rightBase, rightKnob, rightHint, VirtualPad.word(words["RIGHT STICK"] ?? "Aim"))] {
            base.frame = CGRect(x: 0, y: 0, width: radius * 2, height: radius * 2)
            base.layer.cornerRadius = radius
            base.backgroundColor = UIColor(white: 0.02, alpha: 0.28)
            base.layer.borderColor = UIColor(red: 0.925, green: 0.91, blue: 0.88, alpha: 0.22).cgColor
            base.layer.borderWidth = 1
            base.isUserInteractionEnabled = false
            knob.frame = CGRect(x: 0, y: 0, width: 46, height: 46)
            knob.layer.cornerRadius = 23
            knob.backgroundColor = UIColor(red: 0.925, green: 0.91, blue: 0.88, alpha: 0.5)
            knob.isUserInteractionEnabled = false
            hint.text = text.uppercased()
            hint.font = UIFont(name: "Geist-SemiBold", size: 10) ?? .systemFont(ofSize: 10, weight: .semibold)
            hint.textColor = UIColor(red: 0.925, green: 0.91, blue: 0.88, alpha: 0.55)
            hint.textAlignment = .center
            hint.isUserInteractionEnabled = false
            addSubview(base)
            addSubview(knob)
            addSubview(hint)
        }
        for b in buttons {
            let v = UILabel()
            v.numberOfLines = 2
            v.textAlignment = .center
            v.attributedText = VirtualPad.face(b)
            v.backgroundColor = UIColor(white: 0.02, alpha: 0.42)
            v.layer.cornerRadius = b.size / 2
            v.layer.masksToBounds = true
            v.layer.borderWidth = 1
            v.layer.borderColor = UIColor(red: 0.925, green: 0.91, blue: 0.88, alpha: 0.22).cgColor
            v.isUserInteractionEnabled = false
            v.isAccessibilityElement = true
            v.accessibilityLabel = b.label.isEmpty ? b.glyph : "\(b.glyph), \(b.label)"
            v.accessibilityTraits = .button
            addSubview(v)
            buttonViews[b.code] = v
        }
    }
    required init?(coder: NSCoder) { fatalError() }

    /// A guide's action as a button's word: "Fire / aim down sights" → "Fire", "Switch weapon" → "Switch".
    private static func word(_ action: String) -> String {
        let first = action.split(separator: " ").first.map(String.init) ?? action
        return first.count <= 8 ? first : String(first.prefix(7)) + "."
    }

    private static func face(_ b: PadButton) -> NSAttributedString {
        let bone = UIColor(red: 0.925, green: 0.91, blue: 0.88, alpha: 0.92)
        let text = NSMutableAttributedString(string: b.glyph, attributes: [
            .font: UIFont(name: "Geist-SemiBold", size: b.size >= 70 ? 17 : 14) ?? .systemFont(ofSize: 14, weight: .semibold), .foregroundColor: bone])
        if !b.label.isEmpty, b.size >= 50 {
            text.append(NSAttributedString(string: "\n" + b.label.uppercased(), attributes: [
                .font: UIFont(name: "Geist-SemiBold", size: 8) ?? .systemFont(ofSize: 8, weight: .semibold), .foregroundColor: bone.withAlphaComponent(0.6), .kern: 0.4]))
        }
        return text
    }

    // ---- Layout: buttons from the bottom right of the safe area, sticks resting low on each side ----

    private var corner: CGPoint { CGPoint(x: bounds.width - max(safeAreaInsets.right, 12), y: bounds.height - max(safeAreaInsets.bottom, 10)) }
    private var leftRest: CGPoint { CGPoint(x: max(safeAreaInsets.left, 16) + radius + 28, y: bounds.height - max(safeAreaInsets.bottom, 10) - radius - 26) }
    private var rightRest: CGPoint { CGPoint(x: corner.x - 330, y: corner.y - 70) }

    override func layoutSubviews() {
        super.layoutSubviews()
        for b in buttons {
            let y = b.top ? max(safeAreaInsets.top, 6) + b.at.y : corner.y - b.at.y
            buttonViews[b.code]?.frame = CGRect(x: corner.x - b.at.x - b.size / 2, y: y - b.size / 2, width: b.size, height: b.size)
        }
        place(leftBase, leftKnob, leftHint, left, rest: leftRest)
        place(rightBase, rightKnob, rightHint, right, rest: rightRest)
    }

    private func place(_ base: UIView, _ knob: UIView, _ hint: UILabel, _ stick: Stick?, rest: CGPoint) {
        let origin = stick?.origin ?? rest
        base.center = origin
        base.alpha = stick == nil ? 0.55 : 1
        var d = CGPoint(x: (stick?.at.x ?? origin.x) - origin.x, y: (stick?.at.y ?? origin.y) - origin.y)
        let len = hypot(d.x, d.y)
        if len > radius { d = CGPoint(x: d.x / len * radius, y: d.y / len * radius) }
        knob.center = CGPoint(x: origin.x + d.x, y: origin.y + d.y)
        knob.alpha = stick == nil ? 0.5 : 1
        hint.frame = CGRect(x: origin.x - 50, y: origin.y + radius + 4, width: 100, height: 14)
        hint.isHidden = stick != nil
    }

    // ---- Touches ----

    private func button(at p: CGPoint) -> PadButton? {
        buttons.first { b in
            guard let v = buttonViews[b.code] else { return false }
            return hypot(p.x - v.center.x, p.y - v.center.y) <= b.size / 2 + 8
        }
    }
    private func inLeftArea(_ p: CGPoint) -> Bool { p.x < bounds.width * 0.42 && p.y > bounds.height * 0.3 }
    private func inRightArea(_ p: CGPoint) -> Bool { p.x > bounds.width * 0.5 && p.y > bounds.height * 0.22 }

    override func point(inside p: CGPoint, with event: UIEvent?) -> Bool {
        guard !isHidden else { return false }
        return button(at: p) != nil || inLeftArea(p) || inRightArea(p)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let p = t.location(in: self), key = ObjectIdentifier(t)
            if let b = button(at: p) {
                pressed[key] = b.code
                buttonViews[b.code]?.backgroundColor = UIColor(red: 1, green: 0.706, blue: 0.329, alpha: 0.38)
                onButton?(b.code, true)
            } else if inLeftArea(p), left == nil {
                left = Stick(touch: key, origin: p, at: p, began: t.timestamp, moved: 0)
            } else if inRightArea(p), right == nil {
                right = Stick(touch: key, origin: p, at: p, began: t.timestamp, moved: 0)
            }
        }
        setNeedsLayout()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        var changed = false
        for t in touches {
            let key = ObjectIdentifier(t), p = t.location(in: self), q = t.previousLocation(in: self)
            if left?.touch == key { left?.at = p; left?.moved += hypot(p.x - q.x, p.y - q.y); changed = true }
            if right?.touch == key { right?.at = p; right?.moved += hypot(p.x - q.x, p.y - q.y); changed = true }
        }
        if changed { axes(); setNeedsLayout() }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: false) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: true) }

    private func lift(_ touches: Set<UITouch>, cancelled: Bool) {
        for t in touches {
            let key = ObjectIdentifier(t)
            if let code = pressed.removeValue(forKey: key) {
                buttonViews[code]?.backgroundColor = UIColor(white: 0.02, alpha: 0.42)
                onButton?(code, false)
            }
            for side in [0, 1] {
                guard let s = side == 0 ? left : right, s.touch == key else { continue }
                if side == 0 { left = nil } else { right = nil }
                // A tap, not a push: it was meant for the page (a menu under the stick's area).
                if !cancelled, s.moved < 10, t.timestamp - s.began < 0.25 { onTap?(s.origin) }
            }
        }
        axes()
        setNeedsLayout()
    }

    private var sent: [Float] = [0, 0, 0, 0]
    private func axes() {
        func value(_ s: Stick?) -> (Float, Float) {
            guard let s else { return (0, 0) }
            let dx = (s.at.x - s.origin.x) / radius, dy = (s.at.y - s.origin.y) / radius
            let len = max(1, hypot(dx, dy))
            return (Float(dx / len), Float(dy / len))
        }
        let (lx, ly) = value(left), (rx, ry) = value(right)
        let now = [lx, ly, rx, ry]
        guard zip(now, sent).contains(where: { abs($0 - $1) > 0.01 }) else { return }
        sent = now
        onAxes?(now)
    }

    /// Lets go of everything (the app went to the background, a controller took over).
    func reset() {
        for (_, code) in pressed {
            buttonViews[code]?.backgroundColor = UIColor(white: 0.02, alpha: 0.42)
            onButton?(code, false)
        }
        pressed = [:]
        left = nil
        right = nil
        axes()
        setNeedsLayout()
    }
}
