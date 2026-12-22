import cytoscape from "cytoscape";
// @ts-ignore
import { nodeHasKind, edgeHasLabel } from '../utilities/utils.js';
import { ExtractInterfaceSuggestion } from "./refactorEngine.js";
import { IRefactoringStrategy, RefactoringChangeSet } from "./IRefactoringStrategy.js";
import { edgeIsComposed, NodeData, EdgeData } from "../graphPreProcessing/graphPreprocessor.js";
import { JavaGraph } from "../utilities/javaGraph.js";

export class ExtractInterfaceTransformation {

    /**
     * Interface methods are always public, so a non-public method can only move to the interface if it is made public first.
     * true: make them public and move them as well. Shows whether the cycle can technically be removed, but weakens encapsulation.
     * false: only move the public methods. Calls to the other methods keep pointing to the class.
     */
    static MAKE_METHODS_PUBLIC = true;

    /**
     * Clients may call methods on the class that it inherits from a superclass (see inheritedMethodsCalledByClients), so an interface has to declare them.
     * true: each superclass that implements such a method gets an interface that declares it. The new interfaces follow the class hierarchy:
     *       IPolygonFigure extends IAttributeFigure extends Figure, as PolygonFigure extends AttributeFigure extends AbstractFigure implements Figure.
     *       Every interface then only declares methods that its class implements.
     * false: the interface of the class declares them itself. Adds no other types, but declares methods that the class only inherits.
     * Both compile, and the class implements the methods through inheritance in both cases.
     * 
     * Example Suppose we class A extends class AA and a client B which calls a method m of AA on an object of A. 
     *  true: next to IA, also extracts interface IAA with method m, and interface IA extends IAA.
     *  false: extracts only interface IA and declares the method m in it (which A implements through inheritance).
     */
    static EXTRACT_SUPERCLASS_INTERFACES = true;

    /**
     * The existing interfaces that the new interface of a type extends: all interfaces of the type, except those that another one of them already extends.
     * If a superclass of the type also gets a new interface (nextSuperclass), its interfaces are left out too: that new interface extends them.
     */
    static interfacesToExtend(type: cytoscape.NodeSingular, nextSuperclass: cytoscape.NodeSingular | null = null): cytoscape.NodeSingular[] {
        const ofNextSuperclass = new Set(nextSuperclass ? JavaGraph.interfaces(nextSuperclass).map((i) => i.id()) : []);
        const interfaces = JavaGraph.interfaces(type).filter((i) => !ofNextSuperclass.has(i.id()));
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
     * and that a client calls on an object other than itself.
     */
    static inheritedMethodsCalledByClients(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const clients = this.clients(targetNode);
        const calledByAClient = (method: cytoscape.NodeSingular) => clients.some((client) => this.callsOnOtherObject(client, method));
        return this.undeclaredInheritedMethods(targetNode).filter(calledByAClient);
    }

    /** Methods of the superclasses whose signature neither the class nor its interfaces declare. For a signature in several superclasses, the nearest one. */
    private static undeclaredInheritedMethods(targetNode: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const classAndInterfaces = [targetNode, ...JavaGraph.interfaces(targetNode)];
        const declared = new Set(classAndInterfaces.flatMap((type) => type.children().map(JavaGraph.signature)));
        const inherited = new Map<string, cytoscape.NodeSingular>();
        for (const superclass of JavaGraph.superclasses(targetNode)) {
            JavaGraph.methods(superclass).forEach((method) => {
                const signature = JavaGraph.signature(method);
                if (!declared.has(signature) && !inherited.has(signature)) {
                    inherited.set(signature, method);
                }
            });
        }
        return [...inherited.values()];
    }

    /**
     * Whether a client calls a method on an object other than itself. The graph only shows that it calls the method;
     * the source text shows on what, because the export writes every receiver (this.getFillColor()).
     */
    private static callsOnOtherObject(client: cytoscape.NodeSingular, method: cytoscape.NodeSingular): boolean {
        const invokedByClient = client.children().outgoers('edge[label="invokes"]').targets();
        if (!invokedByClient.contains(method)) {
            return false;
        }
        return this.receiversOfCalls(JavaGraph.sourceText(client), method).onOther;
    }

    /** Whether a source text calls a method on this or super, and whether it calls it on another object */
    private static receiversOfCalls(text: string, method: cytoscape.NodeSingular): { onThis: boolean, onOther: boolean } {
        // simpleName includes the parameter types: insertPointAt(java.awt.Point,int)
        const name = String(method.data("properties.simpleName")).split("(")[0].replace(/\$/g, "\\$");
        const calls = [...text.matchAll(new RegExp(`\\.${name}\\(`, "g"))];
        const receiverIsThisOrSuper = (call: RegExpMatchArray) => /(^|[^\w$.])(this|super)$/.test(text.slice(0, call.index));
        const onThis = calls.some(receiverIsThisOrSuper);
        const onOther = calls.some((call) => !receiverIsThisOrSuper(call));
        return { onThis, onOther };
    }

    /**
     * Whether a call to a method of the class goes to the interface after the refactoring, and whether it stays on the class.
     * A call on this or super in the class itself or in a subclass stays on the class, since this has the type of the class.
     * Other calls go to the interface. If the source text shows no call (a method reference), the call goes to the interface.
     */
    private static callTargets(edge: cytoscape.EdgeSingular, targetNode: cytoscape.NodeSingular): { toInterface: boolean, toClass: boolean } {
        const callerClass = JavaGraph.classOf(edge.source());
        const callerIsClassOrSubclass = callerClass.same(targetNode) || JavaGraph.superclasses(callerClass).some((s) => s.same(targetNode));
        if (!callerIsClassOrSubclass) {
            return { toInterface: true, toClass: false };
        }
        const receivers = this.receiversOfCalls(edge.source().data("properties.sourceText") ?? "", edge.target());
        if (!receivers.onThis && !receivers.onOther) {
            return { toInterface: true, toClass: false };
        }
        return { toInterface: receivers.onOther, toClass: receivers.onThis };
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
    
    /**
     * Adds the supertypes of the new interface, so that it can be passed where a supertype of the class is expected (such as super(owner) with a Figure parameter).
     * Declares the inherited methods that clients call, as EXTRACT_SUPERCLASS_INTERFACES says.
     * The calls keep pointing to the superclass, since the graph does not show on which object a method is called.
     */
    private static addSupertypes(cy: cytoscape.Core, changeSet: RefactoringChangeSet, targetNode: cytoscape.NodeSingular, newInterfaceId: string) {
        const methods = this.inheritedMethodsCalledByClients(targetNode);
        // if (methods.length === 0) {
        //     console.log(`No inherited methods called by clients of ${targetNode.data("properties.simpleName")}`);
        //     return;
        // }
        // methods.forEach((method) => console.log(`Inherited method ${JavaGraph.signature(method)} of ${targetNode.data("properties.simpleName")} called by clients`));

        if (!this.EXTRACT_SUPERCLASS_INTERFACES) {
            this.extendInterfaces(changeSet, newInterfaceId, targetNode, null);
            methods.forEach((method) => this.declareInheritedMethod(cy, changeSet, method, newInterfaceId, targetNode, newInterfaceId));
            return;
        }

        // Superclasses that implement one of the methods get an interface that declares it, nearest first
        const implementsOneOf = (superclass: cytoscape.NodeSingular) => methods.some((method) => JavaGraph.classOf(method).same(superclass));
        const implementingSuperclasses = JavaGraph.superclasses(targetNode).filter(implementsOneOf);
        for (const superclass of implementingSuperclasses) {
            const superclassInterfaceId = this.interfaceId(superclass);
            changeSet.addedNodes.push(this.interfaceNode(superclassInterfaceId, superclass.parent().first().id()));
            changeSet.addedEdges.push(this.specializesEdge(superclass.id(), superclassInterfaceId));
            const implementedHere = methods.filter((method) => JavaGraph.classOf(method).same(superclass));
            implementedHere.forEach((method) => this.declareInheritedMethod(cy, changeSet, method, superclassInterfaceId, targetNode, newInterfaceId));
        }

        // Each new interface extends the one of the next superclass in the list, and the existing interfaces in between, as the classes do
        const types = [targetNode, ...implementingSuperclasses];
        types.forEach((type, i) => {
            const interfaceId = i === 0 ? newInterfaceId : this.interfaceId(type);
            const nextSuperclass = types[i + 1] ?? null;
            if (nextSuperclass) {
                changeSet.addedEdges.push(this.specializesEdge(interfaceId, this.interfaceId(nextSuperclass)));
            }
            this.extendInterfaces(changeSet, interfaceId, type, nextSuperclass);
        });
    }

    /** Lets the new interface of a type extend the existing interfaces of interfacesToExtend */
    private static extendInterfaces(changeSet: RefactoringChangeSet, interfaceId: string, type: cytoscape.NodeSingular, nextSuperclass: cytoscape.NodeSingular | null) {
        this.interfacesToExtend(type, nextSuperclass).forEach((superInterface) => {
            changeSet.addedEdges.push(this.specializesEdge(interfaceId, superInterface.id()));
        });
    }

    private static interfaceId = (type: cytoscape.NodeSingular) => "I" + type.data("label");

    /**
     * Declares a method of a superclass in an interface. If it returns the class, the interface method returns the interface of the class,
     * which the inherited method still implements (a subtype as return type is allowed). Parameter types stay the same,
     * because a method with other parameter types would not implement it.
     */
    private static declareInheritedMethod(cy: cytoscape.Core, changeSet: RefactoringChangeSet, method: cytoscape.NodeSingular, interfaceId: string, targetNode: cytoscape.NodeSingular, newInterfaceId: string) {
        const newMethodId = interfaceId + method.id();
        changeSet.addedNodes.push(this.interfaceMethodNode(newMethodId, method.data("label"), interfaceId));
        const signatureEdges = method.outgoers().filter((edge) => edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes"));
        signatureEdges.forEach((edge) => {
            const returnsClass = edgeHasLabel(edge, "returns") && edge.target().same(targetNode);
            const target = returnsClass ? newInterfaceId : edge.target().id();
            const targetClass = returnsClass ? newInterfaceId : JavaGraph.classOf(edge.target()).id();
            IRefactoringStrategy.addEdge(cy, changeSet, edge, newMethodId, interfaceId, target, targetClass);
        });
    }

    private static interfaceNode = (id: string, parent: string): NodeData => ({
        parent, id, label: id, name: id, labels: ["Type", "New"],
        properties: { type: "interface", kind: "interface", simpleName: id, shortname: id, name: id },
    });

    private static interfaceMethodNode = (id: string, label: string, parent: string): NodeData => ({
        parent, id, label, name: label, labels: ["Operation", "New"],
        properties: { kind: "method", simpleName: label, name: "", shortname: "" },
    });

    private static specializesEdge = (source: string, target: string): EdgeData => ({
        source, target, label: "specializes", labels: ["New"], interaction: "specializes", group: "edges",
    });

    static apply(cy: cytoscape.Core, suggestion: ExtractInterfaceSuggestion): {changeSet: RefactoringChangeSet, interfaceId: string} {
        
        const targetNode = cy.getElementById(suggestion.targetClass) // target node is the class which we want an interface for
        targetNode.data("labels").push("Modified")

        const newInterfaceId = this.interfaceId(targetNode)
        
        const refactoringChangeSet: RefactoringChangeSet = {
            addedNodes: [], addedEdges: [], updatedNodes: [],
            removeEdgeIds: [], focus: newInterfaceId,
            removeNodeIds: [], removeEdges: [],
        };

        refactoringChangeSet.addedNodes.push(this.interfaceNode(newInterfaceId, targetNode.parent().first().id()))
        refactoringChangeSet.addedEdges.push(this.specializesEdge(targetNode.id(), newInterfaceId))
        refactoringChangeSet.description = `Added interface ${newInterfaceId}`
        
        // Add original methods to interface
        const originalClassMethods = targetNode.children().filter((child) => nodeHasKind(child, "method") && (this.MAKE_METHODS_PUBLIC || child.data("properties.visibility") === "public"));
        originalClassMethods.forEach((method) => 
            {
                const newMethodId = newInterfaceId + method.id();
                refactoringChangeSet.addedNodes.push(this.interfaceMethodNode(newMethodId, method.data("label"), newInterfaceId))
                
                method.outgoers().filter((edge) => edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes")).forEach((edge) => {
                    if (edge.target().id() === targetNode.id()) {
                        IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, method.id(), targetNode.id(), newInterfaceId, newInterfaceId)
                        IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
                    } else {
                        IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, newMethodId, newInterfaceId, edge.target().id(), JavaGraph.classOf(edge.target()).id())
                    }
                })
                method.incomers().filter((edge) => edgeHasLabel(edge, "invokes")).forEach((edge) => {
                    const targets = this.callTargets(edge, targetNode)
                    if (targets.toInterface) {
                        IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, edge.source().id(), JavaGraph.classOf(edge.source()).id(), newMethodId, newInterfaceId)
                    }
                    if (!targets.toClass) {
                        IRefactoringStrategy.removeEdge(refactoringChangeSet, edge)
                    }
                })
            });

        this.addSupertypes(cy, refactoringChangeSet, targetNode, newInterfaceId)

        // Redirect incoming edges to interface
        targetNode.incomers().edges().forEach((edge) => {
            if (edgeHasLabel(edge, "typed") || edgeHasLabel(edge, "returns") || edgeHasLabel(edge, "parameterizes") || edgeHasLabel(edge, "invokes")) {
                if (edgeHasLabel(edge, "typed") && edge.source().data("properties.kind") === "parameter") {
                    return;
                }
                
                if (edgeHasLabel(edge, "returns") && nodeHasKind(edge.source(), "constructor")) {
                    return; // A constructor always creates the class itself, so it cannot return the interface
                }
                IRefactoringStrategy.addEdge(cy, refactoringChangeSet, edge, edge.source().id(), JavaGraph.classOf(edge.source()).id(), newInterfaceId, newInterfaceId)
                refactoringChangeSet.updatedNodes.push({id: edge.source().id(), newLabel: "Modified"})
                // refactoringChangeSet.updatedNodes.push({id: edge.target().id(), newLabel: "Modified"})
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
