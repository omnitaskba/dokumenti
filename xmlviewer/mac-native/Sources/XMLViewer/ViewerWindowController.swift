import AppKit

private extension NSUserInterfaceItemIdentifier {
    static let nameColumn = NSUserInterfaceItemIdentifier("name")
    static let valueColumn = NSUserInterfaceItemIdentifier("value")
}

private extension NSToolbarItem.Identifier {
    static let expandAll = NSToolbarItem.Identifier("expandAll")
    static let collapseAll = NSToolbarItem.Identifier("collapseAll")
    static let depth = NSToolbarItem.Identifier("depth")
    static let search = NSToolbarItem.Identifier("search")
}

/// Table cell that re-renders its attributed text when the row's selection style changes,
/// so explicit colours stay legible on the selected (emphasised) row.
private final class Cell: NSTableCellView {
    var render: ((Bool) -> NSAttributedString)?
    override var backgroundStyle: NSView.BackgroundStyle {
        didSet { refresh() }
    }
    func refresh() {
        textField?.attributedStringValue = render?(backgroundStyle == .emphasized) ?? NSAttributedString()
    }
}

final class ViewerWindowController: NSWindowController, NSWindowDelegate, NSToolbarDelegate,
    NSOutlineViewDataSource, NSOutlineViewDelegate, NSMenuItemValidation {

    private let root: Node
    private let outline = NSOutlineView()
    private let pathLabel = NSTextField(labelWithString: "")
    private let infoLabel = NSTextField(labelWithString: "")
    private weak var searchItem: NSSearchToolbarItem?

    private let nameFont = NSFont.systemFont(ofSize: 13)
    private let attrFont = NSFont.systemFont(ofSize: 12)
    private let valueFont = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)

    // Search state
    private var searchTerm = ""
    private var matches: [Node] = []
    private var matchIndex = -1
    private var matchSet = Set<ObjectIdentifier>()
    private var keepSet = Set<ObjectIdentifier>()
    private var filteredCache: [ObjectIdentifier: [Node]] = [:]

    init(root: Node) {
        self.root = root
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.minSize = NSSize(width: 500, height: 300)
        window.tabbingMode = .preferred
        window.tabbingIdentifier = "XMLViewerWindow"
        super.init(window: window)
        shouldCascadeWindows = true
        window.delegate = self
        buildContent()
        buildToolbar()
        window.center()
        outline.reloadData()
        expand(toDepth: 1)
        updateInfo()
    }

    required init?(coder: NSCoder) { fatalError("not supported") }

    // MARK: - Layout

    private func buildContent() {
        let nameCol = NSTableColumn(identifier: .nameColumn)
        nameCol.title = "Element"
        nameCol.width = 420
        nameCol.minWidth = 120
        nameCol.resizingMask = .userResizingMask
        let valueCol = NSTableColumn(identifier: .valueColumn)
        valueCol.title = "Value"
        valueCol.width = 600
        valueCol.minWidth = 100
        valueCol.resizingMask = [.userResizingMask, .autoresizingMask]
        outline.addTableColumn(nameCol)
        outline.addTableColumn(valueCol)
        outline.outlineTableColumn = nameCol
        outline.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        outline.style = .plain
        outline.usesAlternatingRowBackgroundColors = true
        outline.rowHeight = 20
        outline.indentationPerLevel = 14
        outline.allowsMultipleSelection = false
        outline.autosaveName = "XMLViewerOutline"
        outline.autosaveTableColumns = true
        outline.dataSource = self
        outline.delegate = self
        outline.target = self
        outline.doubleAction = #selector(toggleRow(_:))
        outline.registerForDraggedTypes([.fileURL])
        outline.menu = contextMenu()

        let scroll = NSScrollView()
        scroll.documentView = outline
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.translatesAutoresizingMaskIntoConstraints = false

        let divider = NSBox()
        divider.boxType = .separator
        divider.translatesAutoresizingMaskIntoConstraints = false

        pathLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        pathLabel.textColor = .secondaryLabelColor
        pathLabel.lineBreakMode = .byTruncatingHead
        pathLabel.isSelectable = true
        pathLabel.placeholderString = "Select a row to see its path"
        pathLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        pathLabel.translatesAutoresizingMaskIntoConstraints = false

        infoLabel.font = .systemFont(ofSize: 11)
        infoLabel.textColor = .secondaryLabelColor
        infoLabel.alignment = .right
        infoLabel.setContentHuggingPriority(.required, for: .horizontal)
        infoLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        infoLabel.translatesAutoresizingMaskIntoConstraints = false

        let content = NSView()
        content.addSubview(scroll)
        content.addSubview(divider)
        content.addSubview(pathLabel)
        content.addSubview(infoLabel)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: content.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            divider.topAnchor.constraint(equalTo: scroll.bottomAnchor),
            divider.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            divider.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            pathLabel.topAnchor.constraint(equalTo: divider.bottomAnchor, constant: 4),
            pathLabel.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -5),
            pathLabel.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 10),
            infoLabel.leadingAnchor.constraint(greaterThanOrEqualTo: pathLabel.trailingAnchor, constant: 12),
            infoLabel.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -10),
            infoLabel.centerYAnchor.constraint(equalTo: pathLabel.centerYAnchor),
        ])
        window?.contentView = content
    }

    private func contextMenu() -> NSMenu {
        let m = NSMenu()
        m.addItem(withTitle: "Copy Value", action: #selector(copyValue(_:)), keyEquivalent: "").target = self
        m.addItem(withTitle: "Copy XML", action: #selector(copyXML(_:)), keyEquivalent: "").target = self
        m.addItem(withTitle: "Copy Path", action: #selector(copyPath(_:)), keyEquivalent: "").target = self
        m.addItem(.separator())
        m.addItem(withTitle: "Expand Children", action: #selector(expandClicked(_:)), keyEquivalent: "").target = self
        m.addItem(withTitle: "Collapse Children", action: #selector(collapseClicked(_:)), keyEquivalent: "").target = self
        return m
    }

    private func buildToolbar() {
        let tb = NSToolbar(identifier: "XMLViewerToolbar")
        tb.delegate = self
        tb.displayMode = .iconOnly
        tb.allowsUserCustomization = false
        window?.toolbar = tb
        window?.toolbarStyle = .unified
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.collapseAll, .expandAll, .depth, .flexibleSpace, .search]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        switch id {
        case .expandAll:
            return button(id, "Expand All", "rectangle.expand.vertical", #selector(expandAll(_:)))
        case .collapseAll:
            return button(id, "Collapse All", "rectangle.compress.vertical", #selector(collapseAll(_:)))
        case .depth:
            let seg = NSSegmentedControl(labels: ["1", "2", "3", "4"], trackingMode: .momentary,
                                         target: self, action: #selector(depthSegment(_:)))
            for i in 0..<4 { seg.setToolTip("Expand to depth \(i + 1)", forSegment: i) }
            let item = NSToolbarItem(itemIdentifier: id)
            item.view = seg
            item.label = "Depth"
            item.toolTip = "Expand to depth"
            return item
        case .search:
            let item = NSSearchToolbarItem(itemIdentifier: id)
            item.searchField.placeholderString = "Filter names, attributes, values"
            item.searchField.sendsWholeSearchString = false
            item.searchField.sendsSearchStringImmediately = false
            item.searchField.target = self
            item.searchField.action = #selector(searchChanged(_:))
            item.preferredWidthForSearchField = 300
            searchItem = item
            return item
        default:
            return nil
        }
    }

    private func button(_ id: NSToolbarItem.Identifier, _ label: String, _ symbol: String, _ action: Selector) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: id)
        item.label = label
        item.toolTip = label
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
        if item.image == nil { item.title = label }
        item.isBordered = true
        item.target = self
        item.action = action
        return item
    }

    // MARK: - Data source

    private var filtering: Bool { !searchTerm.isEmpty }

    private func visibleChildren(_ node: Node) -> [Node] {
        guard filtering else { return node.children }
        let id = ObjectIdentifier(node)
        if let c = filteredCache[id] { return c }
        // A matching node (or anything under one) shows its whole subtree.
        var underMatch = false
        var n: Node? = node
        while let cur = n {
            if matchSet.contains(ObjectIdentifier(cur)) { underMatch = true; break }
            n = cur.parent
        }
        let c = underMatch ? node.children : node.children.filter {
            let cid = ObjectIdentifier($0)
            return keepSet.contains(cid) || matchSet.contains(cid)
        }
        filteredCache[id] = c
        return c
    }

    func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
        guard let node = item as? Node else { return (filtering && matches.isEmpty) ? 0 : 1 }
        return visibleChildren(node).count
    }

    func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any {
        guard let node = item as? Node else { return root }
        return visibleChildren(node)[index]
    }

    func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool {
        guard let node = item as? Node else { return false }
        return !visibleChildren(node).isEmpty
    }

    // Dropping files onto the window opens them.
    func outlineView(_ outlineView: NSOutlineView, validateDrop info: NSDraggingInfo,
                     proposedItem item: Any?, proposedChildIndex index: Int) -> NSDragOperation {
        guard !fileURLs(info).isEmpty else { return [] }
        outlineView.setDropItem(nil, dropChildIndex: NSOutlineViewDropOnItemIndex)
        return .copy
    }

    func outlineView(_ outlineView: NSOutlineView, acceptDrop info: NSDraggingInfo,
                     item: Any?, childIndex index: Int) -> Bool {
        let urls = fileURLs(info)
        for url in urls {
            NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, error in
                if let error { NSApp.presentError(error) }
            }
        }
        return !urls.isEmpty
    }

    private func fileURLs(_ info: NSDraggingInfo) -> [URL] {
        (info.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                             options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
    }

    // MARK: - Delegate

    func outlineView(_ outlineView: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any) -> NSView? {
        guard let node = item as? Node, let col = tableColumn else { return nil }
        let id = col.identifier
        let cell = (outlineView.makeView(withIdentifier: id, owner: self) as? Cell) ?? makeCell(id)
        if id == .nameColumn {
            cell.render = { [unowned self] sel in self.nameString(node, selected: sel) }
            cell.toolTip = nil
        } else {
            cell.render = { [unowned self] sel in self.valueString(node, selected: sel) }
            cell.toolTip = node.value.count > 40 ? String(node.value.prefix(2000)) : nil
        }
        cell.refresh()
        return cell
    }

    private func makeCell(_ id: NSUserInterfaceItemIdentifier) -> Cell {
        let cell = Cell()
        cell.identifier = id
        let tf = NSTextField(labelWithString: "")
        tf.lineBreakMode = .byTruncatingTail
        tf.usesSingleLineMode = true
        tf.maximumNumberOfLines = 1
        tf.translatesAutoresizingMaskIntoConstraints = false
        tf.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        cell.addSubview(tf)
        cell.textField = tf
        NSLayoutConstraint.activate([
            tf.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 2),
            tf.trailingAnchor.constraint(equalTo: cell.trailingAnchor, constant: -2),
            tf.centerYAnchor.constraint(equalTo: cell.centerYAnchor),
        ])
        return cell
    }

    private func nameString(_ node: Node, selected: Bool) -> NSAttributedString {
        let fg: NSColor = selected ? .alternateSelectedControlTextColor : .labelColor
        let dim: NSColor = selected ? NSColor.alternateSelectedControlTextColor.withAlphaComponent(0.75) : .secondaryLabelColor
        let s = NSMutableAttributedString(string: node.name, attributes: [
            .font: node.isElement ? nameFont : NSFontManager.shared.convert(nameFont, toHaveTrait: .italicFontMask),
            .foregroundColor: node.isElement ? fg : dim,
        ])
        for (k, v) in node.attributes {
            s.append(NSAttributedString(string: "  \(k)=\"\(Node.singleLine(v))\"",
                                        attributes: [.font: attrFont, .foregroundColor: dim]))
        }
        highlight(s)
        return s
    }

    private func valueString(_ node: Node, selected: Bool) -> NSAttributedString {
        let fg: NSColor = selected ? .alternateSelectedControlTextColor : .labelColor
        let s = NSMutableAttributedString(string: node.displayValue,
                                          attributes: [.font: valueFont, .foregroundColor: fg])
        highlight(s)
        return s
    }

    private func highlight(_ s: NSMutableAttributedString) {
        guard filtering else { return }
        let str = s.string as NSString
        var range = NSRange(location: 0, length: str.length)
        while range.length > 0 {
            let f = str.range(of: searchTerm, options: .caseInsensitive, range: range)
            if f.location == NSNotFound { break }
            s.addAttributes([.backgroundColor: NSColor.findHighlightColor, .foregroundColor: NSColor.black], range: f)
            let next = f.location + max(f.length, 1)
            range = NSRange(location: next, length: str.length - next)
        }
    }

    func outlineViewSelectionDidChange(_ notification: Notification) {
        pathLabel.stringValue = selectedNode?.path ?? ""
    }

    // MARK: - Selection helpers

    private var selectedNode: Node? {
        let row = outline.selectedRow
        return row >= 0 ? outline.item(atRow: row) as? Node : nil
    }

    /// Context-menu target: the clicked row if any, else the selection.
    private var targetNode: Node? {
        let row = outline.clickedRow
        if row >= 0 { return outline.item(atRow: row) as? Node }
        return selectedNode
    }

    private func reveal(_ node: Node, select: Bool = true) {
        var chain: [Node] = []
        var p = node.parent
        while let a = p { chain.append(a); p = a.parent }
        for a in chain.reversed() where !outline.isItemExpanded(a) { outline.expandItem(a) }
        let row = outline.row(forItem: node)
        guard row >= 0 else { return }
        if select { outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false) }
        outline.scrollRowToVisible(row)
    }

    // MARK: - Actions

    @objc func expandAll(_ sender: Any?) {
        let selected = selectedNode
        expandFully(root)
        if let n = selected { reveal(n) }
    }

    @objc func collapseAll(_ sender: Any?) {
        collapseFully(root)
    }

    // Inserting or removing rows one subtree at a time in a large, already-visible tree is quadratic.
    // Collapsing the item alone removes its rows in one step; reloading it then drops the
    // remembered expansion of its (now hidden) descendants. Expanding from a collapsed item
    // inserts all rows in one step.
    private func collapseFully(_ node: Node) {
        outline.collapseItem(node, collapseChildren: false)
        if node === root {
            outline.reloadData()
        } else {
            outline.reloadItem(node, reloadChildren: true)
        }
    }

    private func expandFully(_ node: Node) {
        collapseFully(node)
        outline.expandItem(node, expandChildren: true)
    }

    @objc func depthSegment(_ sender: NSSegmentedControl) {
        expand(toDepth: sender.selectedSegment + 1)
    }

    @objc func expandToDepthFromMenu(_ sender: NSMenuItem) {
        expand(toDepth: sender.tag)
    }

    private func expand(toDepth d: Int) {
        let selected = selectedNode
        collapseFully(root)
        // Only visible items can be expanded. Going bottom-up keeps each expansion from shifting
        // the rows already inserted below it.
        func rec(_ n: Node) {
            guard n.depth < d else { return }
            outline.expandItem(n)
            for c in visibleChildren(n).reversed() where !c.children.isEmpty { rec(c) }
        }
        if outline.numberOfRows > 0 { rec(root) }
        if let s = selected { reveal(s) }
    }

    @objc func toggleRow(_ sender: Any?) {
        let row = outline.clickedRow
        guard row >= 0, let node = outline.item(atRow: row) else { return }
        if outline.isItemExpanded(node) { outline.collapseItem(node) } else { outline.expandItem(node) }
    }

    @objc func expandClicked(_ sender: Any?) {
        if let n = targetNode { expandFully(n) }
    }

    @objc func collapseClicked(_ sender: Any?) {
        if let n = targetNode { collapseFully(n) }
    }

    @objc func copy(_ sender: Any?) {
        if let n = selectedNode { putOnPasteboard(n.copyText) }
    }

    @objc func copyValue(_ sender: Any?) {
        if let n = targetNode { putOnPasteboard(n.copyText) }
    }

    @objc func copyXML(_ sender: Any?) {
        if let n = targetNode { putOnPasteboard(n.xml.xmlString(options: [.nodePrettyPrint])) }
    }

    @objc func copyPath(_ sender: Any?) {
        if let n = targetNode { putOnPasteboard(n.path) }
    }

    private func putOnPasteboard(_ s: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
    }

    @objc func focusSearch(_ sender: Any?) {
        searchItem?.beginSearchInteraction()
    }

    @objc func findNext(_ sender: Any?) { step(1) }
    @objc func findPrevious(_ sender: Any?) { step(-1) }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(copy(_:)):
            return selectedNode != nil
        case #selector(copyValue(_:)), #selector(copyXML(_:)), #selector(copyPath(_:)),
             #selector(expandClicked(_:)), #selector(collapseClicked(_:)):
            return targetNode != nil
        case #selector(findNext(_:)), #selector(findPrevious(_:)):
            return !matches.isEmpty
        default:
            return true
        }
    }

    // MARK: - Search

    @objc func searchChanged(_ sender: NSSearchField) {
        let term = sender.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if term == searchTerm {
            step(1) // Return in the search field with an unchanged term jumps to the next match.
            return
        }
        applySearch(term)
    }

    private func applySearch(_ term: String) {
        let previouslySelected = selectedNode
        // Collapse while the old tree is still in place, so reloadData has few rows to rebuild.
        collapseFully(root)
        searchTerm = term
        matches = []
        matchIndex = -1
        matchSet = []
        keepSet = []
        filteredCache = [:]

        if !term.isEmpty {
            root.walk { node in
                guard node.searchText.contains(term) else { return }
                matches.append(node)
                matchSet.insert(ObjectIdentifier(node))
                var p = node.parent
                while let a = p, keepSet.insert(ObjectIdentifier(a)).inserted { p = a.parent }
            }
        }

        outline.reloadData()

        if term.isEmpty {
            expand(toDepth: 1)
            if let n = previouslySelected { reveal(n) }
        } else {
            // The filtered tree holds only matches, their ancestors and the matches' own subtrees:
            // expand it in one call (per-item expandItem calls are far slower on thousands of rows).
            outline.expandItem(root, expandChildren: true) // root is collapsed here, see collapseFully
            if !matches.isEmpty {
                matchIndex = 0
                reveal(matches[0])
            }
        }
        updateInfo()
    }

    private func step(_ delta: Int) {
        guard !matches.isEmpty else { return }
        matchIndex = ((matchIndex + delta) % matches.count + matches.count) % matches.count
        reveal(matches[matchIndex])
        updateInfo()
    }

    private func updateInfo() {
        if filtering {
            infoLabel.stringValue = matches.isEmpty
                ? "No matches"
                : "\(matchIndex + 1) of \(matches.count) matches  (Return / ⌘G for next)"
        } else {
            infoLabel.stringValue = "\(root.name)"
        }
    }
}
