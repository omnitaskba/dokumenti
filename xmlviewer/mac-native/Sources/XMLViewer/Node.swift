import Foundation

/// A lazily-built view model over an XMLNode. Children are created on first access.
final class Node {
    let xml: XMLNode
    weak var parent: Node?
    let depth: Int
    private var _children: [Node]?

    init(xml: XMLNode, parent: Node?, depth: Int) {
        self.xml = xml
        self.parent = parent
        self.depth = depth
    }

    var isElement: Bool { xml.kind == .element }

    /// Displayed children. An element with element children shows elements, comments and
    /// non-blank text (mixed content). An element with only text is a leaf; its text is its value.
    var children: [Node] {
        if let c = _children { return c }
        var result: [Node] = []
        if isElement, let kids = xml.children, kids.contains(where: { $0.kind == .element }) {
            result.reserveCapacity(kids.count)
            for k in kids {
                switch k.kind {
                case .element, .comment, .processingInstruction:
                    result.append(Node(xml: k, parent: self, depth: depth + 1))
                case .text:
                    if !(k.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        result.append(Node(xml: k, parent: self, depth: depth + 1))
                    }
                default:
                    break
                }
            }
        }
        _children = result
        return result
    }

    lazy var name: String = {
        switch xml.kind {
        case .element: return xml.name ?? ""
        case .text: return "#text"
        case .comment: return "#comment"
        case .processingInstruction: return "?" + (xml.name ?? "")
        default: return xml.name ?? ""
        }
    }()

    lazy var attributes: [(String, String)] = {
        guard let el = xml as? XMLElement else { return [] }
        var out: [(String, String)] = []
        for ns in el.namespaces ?? [] {
            let prefix = ns.name ?? ""
            out.append((prefix.isEmpty ? "xmlns" : "xmlns:\(prefix)", ns.stringValue ?? ""))
        }
        for a in el.attributes ?? [] {
            out.append((a.name ?? "", a.stringValue ?? ""))
        }
        return out
    }()

    /// Text value for leaves (elements without element children, text and comment nodes).
    lazy var value: String = {
        if isElement && !children.isEmpty { return "" }
        return (xml.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }()

    lazy var displayValue: String = Node.singleLine(String(value.prefix(1000)))

    lazy var searchText: String = {
        var s = name
        for (k, v) in attributes { s += " \(k)=\"\(v)\"" }
        s += " " + value
        return s.lowercased()
    }()

    static func singleLine(_ s: String) -> String {
        guard s.contains(where: { $0 == "\n" || $0 == "\r" || $0 == "\t" }) else { return s }
        return s.replacingOccurrences(of: "\r\n", with: " ⏎ ")
            .replacingOccurrences(of: "\n", with: " ⏎ ")
            .replacingOccurrences(of: "\r", with: " ⏎ ")
            .replacingOccurrences(of: "\t", with: " ")
    }

    var path: String {
        var parts: [String] = []
        var n: Node? = self
        while let cur = n {
            parts.append(cur.pathComponent)
            n = cur.parent
        }
        return "/" + parts.reversed().joined(separator: "/")
    }

    private var pathComponent: String {
        switch xml.kind {
        case .text: return "text()"
        case .comment: return "comment()"
        case .processingInstruction: return "processing-instruction()"
        default: break
        }
        guard let p = parent else { return name }
        let same = p.children.filter { $0.isElement && $0.name == name }
        if same.count > 1, let i = same.firstIndex(where: { $0 === self }) {
            return "\(name)[\(i + 1)]"
        }
        return name
    }

    /// What ⌘C copies: the value for leaves, the node's XML otherwise.
    var copyText: String {
        if children.isEmpty && !(value.isEmpty && !attributes.isEmpty) {
            return value
        }
        return xml.xmlString(options: [.nodePrettyPrint])
    }

    func walk(_ visit: (Node) -> Void) {
        visit(self)
        for c in children { c.walk(visit) }
    }
}

