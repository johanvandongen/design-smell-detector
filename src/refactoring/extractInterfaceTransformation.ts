import cytoscape from "cytoscape";
// @ts-ignore
import { nodeHasKind, edgeHasLabel } from '../utilities/utils.js';
import { ExtractInterfaceSuggestion } from "./refactorEngine.js";
import { IRefactoringStrategy, RefactoringChangeSet } from "./IRefactoringStrategy.js";
import { edgeIsComposed } from "../graphPreProcessing/graphPreprocessor.js";
import { JavaGraph } from "../utilities/javaGraph.js";

export class ExtractInterfaceTransformation {

    /**
     * Interface methods are always public, so a non-public method can only move to the interface if it is made public first.
     * true: make them public and move them as well. Shows whether the cycle can technically be removed, but weakens encapsulation.
     * false: only move the public methods. Calls to the other methods keep pointing to the class.
     */
    static MAKE_METHODS_PUBLIC = true;

    /** The interfaces that the new interface extends: all interfaces of the class, except those that another one of them already extends */
    static interfacesToExtend(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const interfaces = JavaGraph.interfaces(targetNode);
        const extendedByOther = new Set(interfaces.flatMap((i) => JavaGraph.interfaces(i).map((e) => e.id())));
        return interfaces.filter((i) => !extendedByOther.has(i.id()));
    }

    /** Classes whose references to the class become references to the interface */
    private static clients(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const clients = new Map<string, cytoscape.NodeSingular>();
        targetNode.incomers().edges().filter((e) => ["typed", "returns", "parameterizes"].includes(e.data("label")) && e.source().data("properties.kind") !== "parameter")
            .union(targetNode.children().incomers().edges().filter((e) => edgeHasLabel(e, "invokes")))
            .forEach((e) => { const c = JavaGraph.classOf(e.source()); clients.set(c.id(), c); });
        clients.delete(targetNode.id());
        return [...clients.values()];
    }

    /**
     * Methods that the class inherits from a superclass in the project, that neither the class nor its interfaces declare,
     * and that a client calls on an object other than itself. They are found by name in the source text, which states every receiver
     * explicitly (this.getFillColor()), so a call on this or super does not count.
     */
    static inheritedMethodsCalledByClients(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const declared = new Set([targetNode, ...JavaGraph.interfaces(targetNode)].flatMap((t) => t.children().map(JavaGraph.signature)));
        const inherited = new Map<string, cytoscape.NodeSingular>(); // nearest declaration of each signature
        JavaGraph.superclasses(targetNode).forEach((superclass) => JavaGraph.methods(superclass).forEach((m) => {
            const signature = JavaGraph.signature(m);
            if (!declared.has(signature) && !inherited.has(signature)) { inherited.set(signature, m); }
        }));
        const calledOnOtherObject = (text: string, name: string) => [...text.matchAll(new RegExp(`\\.${name}\\(`, "g"))]
            .some((match) => !/(^|[^\w$.])(this|super)$/.test(text.slice(0, match.index)));
        const clients = this.clients(targetNode);
        return [...inherited.values()].filter((m) => clients.some((client) =>
            client.children().outgoers('edge[label="invokes"]').targets().filter((t) => t.id() === m.id()).nonempty()
            && calledOnOtherObject(JavaGraph.sourceText(client), m.data("properties.simpleName"))));
    }

    /**
     * Superclasses of the class that a client may use as the type of a reference to the class, such as List<SubMetric> for an ATAMetric.
     * An interface cannot extend a class, so such a reference cannot hold the interface.
     * Found when the source text of the client names the superclass, or when the client calls a method or constructor with a parameter of that type.
     */
    static superclassesUsedByClients(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const clients = this.clients(targetNode);
        const named = (text: string, type: cytoscape.NodeSingular) => new RegExp(`(^|[^\\w$.])${type.id().replace(/\$/g, ".").replace(/\./g, "\\.")}(?![\\w$])`).test(text);
        return JavaGraph.superclasses(targetNode).filter((superclass) => clients.some((client) =>
            named(JavaGraph.sourceText(client), superclass)
            || client.children().outgoers('edge[label="invokes"]').targets().outgoers('edge[label="parameterizes"]').targets().filter((t) => t.id() === superclass.id()).nonempty()));
    }

    /** Whether the interface can replace the class for all clients, as far as the supertypes within the project are concerned */
    static supertypesAllowInterface(targetNode: cytoscape.NodeSingular): boolean {
        const inheritedCanBePublic = this.MAKE_METHODS_PUBLIC || this.inheritedMethodsCalledByClients(targetNode).every((m) => m.data("properties.visibility") === "public");
        return inheritedCanBePublic && this.superclassesUsedByClients(targetNode).length === 0;
    }

    static addEdge(changeSet: RefactoringChangeSet, edge: cytoscape.EdgeSingular, sourceParent: string, targetParent: string, source?: string) {
        if (source) {
            changeSet.addedEdges.push({
                interaction: edge.data("interaction"),
                group: "edges",
                label: edge.data("label"),
                source: source,
                target: targetParent
            })
        }

        const interactions: { [key: string]: string } = {
            "returns": "produces",
            "parameterizes": "accepts",
            "typed": "holds",
            "invokes": "calls"
        }

        const interaction:string = edge.data("interaction")
        if (!Object.hasOwn(interactions, interaction)) {
            throw Error ("unknown interaction")
        }
        const classLevelInteraction: string = interactions[interaction]
        const newEdgeId = sourceParent + "-" + classLevelInteraction + "-" + targetParent;
        if (!changeSet.addedEdges.some((e) => e.id === newEdgeId) && sourceParent !== targetParent) {
            changeSet.addedEdges.push({
                id: newEdgeId,
                interaction: classLevelInteraction,
                group: "edges",
                label: classLevelInteraction,
                source: sourceParent,
                target: targetParent
            })
        }
    }
    
    static apply(cy: cytoscape.Core, suggestion: ExtractInterfaceSuggestion): {changeSet: RefactoringChangeSet, interfaceId: string} {
        
        const targetNode = cy.getElementById(suggestion.targetClass) // target node is the class which we want an interface for
        targetNode.data("labels").push("Modified")

        const newInterfaceId = "I" + targetNode.data("label")
        
        const refactoringChangeSet: RefactoringChangeSet = {
            addedNodes: [], addedEdges: [], updatedNodes: [],
            removeEdgeIds: [], focus: newInterfaceId,
            removeNodeIds: [], removeEdges: [],
        };

        refactoringChangeSet.addedNodes.push({
            parent: targetNode.parent().first().id(), 
            id: newInterfaceId, 
            label: newInterfaceId,  
            name: newInterfaceId, 
            labels: ["Type", "New"], 
            properties: {
                type: "interface",
                kind: "interface",
                simpleName: newInterfaceId,
                shortname: newInterfaceId,
                name: newInterfaceId
            }})
        refactoringChangeSet.addedEdges.push({
            source: targetNode.id(), target: newInterfaceId, label: 'specializes', labels: ["New"],
            interaction: "specializes",
            group: "edges"
        })
        refactoringChangeSet.description = `Added interface ${newInterfaceId}`
        
        // Add original methods to interface
        const originalClassMethods = targetNode.children().filter((child) => nodeHasKind(child, "method") && (this.MAKE_METHODS_PUBLIC || child.data("properties.visibility") === "public"));
        originalClassMethods.forEach((method) => 
            {
                const newMethodId = newInterfaceId + method.id();
                const label = method.data("label")
                refactoringChangeSet.addedNodes.push({ parent: newInterfaceId, id: newMethodId, label: label,  name: label, labels: ["Operation", "New"], properties: {
                    "kind": "method", "simpleName": label,
                    name: "",
                    shortname: ""
                } })
                
                method.outgoers().filter((edge) => edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes")).forEach((edge) => {
                    if (edge.target().id() === targetNode.id()) {
                        IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, method.id(), targetNode.id(), newInterfaceId, newInterfaceId)
                        IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
                    } else {
                        IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, newMethodId, newInterfaceId, edge.target().id(), JavaGraph.classOf(edge.target()).id())
                    }
                })
                method.incomers().filter((edge) => edgeHasLabel(edge, "invokes")).forEach((edge) => {
                    IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, edge.source().id(), JavaGraph.classOf(edge.source()).id(), newMethodId, newInterfaceId)
                    IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
                })
            });

        // The interface extends the interfaces of the class, so that it can be passed where one of them is expected (such as super(owner) with a Figure parameter)
        this.interfacesToExtend(targetNode).forEach((superInterface) => {
            refactoringChangeSet.addedEdges.push({
                source: newInterfaceId, target: superInterface.id(), label: 'specializes', labels: ["New"],
                interaction: "specializes",
                group: "edges"
            })
        })

        // Inherited methods that clients may call on the interface are declared in it as well. The class inherits their implementation.
        // The calls stay with the superclass, since the graph does not show on which object a method is called.
        this.inheritedMethodsCalledByClients(targetNode).forEach((method) => {
            const newMethodId = newInterfaceId + method.id();
            const label = method.data("label")
            refactoringChangeSet.addedNodes.push({ parent: newInterfaceId, id: newMethodId, label: label,  name: label, labels: ["Operation", "New"], properties: {
                "kind": "method", "simpleName": label,
                name: "",
                shortname: ""
            } })
            method.outgoers().filter((edge) => edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes")).forEach((edge) => {
                const target = edge.target().id() === targetNode.id() ? newInterfaceId : edge.target().id()
                IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, newMethodId, newInterfaceId, target, target === newInterfaceId ? newInterfaceId : JavaGraph.classOf(edge.target()).id())
            })
        })


        // Redirect incoming edges to interface
        targetNode.incomers().edges().forEach((edge) => {
            if (edgeHasLabel(edge, "typed") || edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes") || edgeHasLabel(edge, "invokes")) {
                if (edgeHasLabel(edge, "typed") && edge.source().data("properties.kind") === "parameter") {
                    return;
                }
                IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, edge.source().id(), JavaGraph.classOf(edge.source()).id(), newInterfaceId, newInterfaceId)
                refactoringChangeSet.updatedNodes.push({id: edge.source().id(), newLabel: "Modified"})
                refactoringChangeSet.updatedNodes.push({id: edge.target().id(), newLabel: "Modified"})
                refactoringChangeSet.removeEdgeIds.push(edge.id());
                IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
            }
        })
        // Update composed edges
        // targetNode.incomers().edges().forEach((edge) => {
        //     if (edgeIsComposed(edge)) {
        //         IRefactoringStrategy.addEdgeInteraction(cy, refactoringChangeSet, edge.data('interaction'), edge.source().id(), edge.source().id(), newInterfaceId, newInterfaceId)
        //         IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
        //     }
        // })
        // const removeComposedEdges = cy.edges().filter((e) => e.target().id() === targetNode.id() && (edgeHasLabel(e, "accepts") || edgeHasLabel(e, "holds") || edgeHasLabel(e, "produces") || edgeHasLabel(e, "calls"))).map((e) => e.id())
        // refactoringChangeSet.removeEdgeIds.push(...removeComposedEdges)

        return {changeSet: refactoringChangeSet, interfaceId: newInterfaceId}
    }
}
