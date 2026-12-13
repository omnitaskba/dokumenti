import AppKit

@objc(XMLViewerDocument)
final class XMLViewerDocument: NSDocument {
    private var xmlDocument: XMLDocument?

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { true }

    override func read(from data: Data, ofType typeName: String) throws {
        do {
            xmlDocument = try XMLDocument(data: data, options: [.nodeLoadExternalEntitiesNever])
        } catch {
            throw NSError(domain: "XMLViewer", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "This file is not well-formed XML.",
                NSLocalizedFailureReasonErrorKey: "This file is not well-formed XML.",
                NSLocalizedRecoverySuggestionErrorKey: (error as NSError).localizedDescription,
            ])
        }
        if xmlDocument?.rootElement() == nil {
            throw NSError(domain: "XMLViewer", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "This XML file has no root element.",
                NSLocalizedFailureReasonErrorKey: "This XML file has no root element.",
            ])
        }
    }

    override func data(ofType typeName: String) throws -> Data {
        throw NSError(domain: NSCocoaErrorDomain, code: NSFeatureUnsupportedError,
                      userInfo: [NSLocalizedDescriptionKey: "XML Viewer is read-only."])
    }

    override func makeWindowControllers() {
        guard let rootElement = xmlDocument?.rootElement() else { return }
        let root = Node(xml: rootElement, parent: nil, depth: 0)
        addWindowController(ViewerWindowController(root: root))
    }
}
