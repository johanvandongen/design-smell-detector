import cytoscape from "cytoscape";
// @ts-ignore
import { nodeHasKind, nodeHasLabel } from './utils.js';

/**
 * Utility queries on the cytoscape graph that represents a Java codebase.
 */
export class JavaGraph {
    static isInterface = (node: cytoscape.NodeSingular): boolean => node.data("properties.kind") === "interface";

    /** The class or interface a node belongs to: the node itself for a type, the parent for a method, constructor or field. */
    static classOf = (node: cytoscape.NodeSingular): cytoscape.NodeSingular => nodeHasLabel(node, "Type") ? node : node.parent().first();

    /** Whether one class is nested in another, at any depth. Takes ids, since nested classes are named Outer$Inner. */
    static isNestedIn = (inner: string, outer: string): boolean => inner.startsWith(outer + "$");

    /** Direct supertypes: the superclass and the interfaces. The JSON exports both extends and implements as specializes. */
    static supertypes = (node: cytoscape.NodeSingular): cytoscape.NodeCollection => node.outgoers('edge[label="specializes"]').targets();

    /** The direct superclass within the project, or null. An interface has none. */
    static superclass(type: cytoscape.NodeSingular): cytoscape.NodeSingular | null {
        if (this.isInterface(type)) { return null; }
        const superclass = this.supertypes(type).filter((t) => !this.isInterface(t));
        return superclass.empty() ? null : superclass.nodes().first();
    }

    /** All superclasses within the project, nearest first */
    static superclasses(type: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const superclasses: cytoscape.NodeSingular[] = [];
        for (let current = this.superclass(type); current && !superclasses.some((s) => s.id() === current!.id()); current = this.superclass(current)) {
            superclasses.push(current);
        }
        return superclasses;
    }

    /** All interfaces within the project that a type implements or extends, directly, through its superclasses or through other interfaces */
    static interfaces(type: cytoscape.NodeSingular): cytoscape.NodeSingular[] {
        const interfaces = new Map<string, cytoscape.NodeSingular>();
        const visit = (t: cytoscape.NodeSingular) => this.supertypes(t).filter((s) => this.isInterface(s)).forEach((superInterface) => {
            if (interfaces.has(superInterface.id())) { return; }
            interfaces.set(superInterface.id(), superInterface);
            visit(superInterface);
        });
        [type, ...this.superclasses(type)].forEach(visit);
        return [...interfaces.values()];
    }

    /** Methods (not static methods or constructors) declared in a type */
    static methods = (type: cytoscape.NodeSingular): cytoscape.NodeCollection => type.children().filter((child) => nodeHasKind(child, "method"));

    /** Fields declared in a type */
    static fields = (type: cytoscape.NodeSingular): cytoscape.NodeCollection => type.children().filter((child) => nodeHasKind(child, "field"));

    /** Signature of a member without its class, such as getFillColor() or draw(java.awt.Graphics) */
    static signature = (member: cytoscape.NodeSingular): string => member.id().slice(this.classOf(member).id().length + 1);

    /** The source text of all members of a type. The JSON has no source text for the type itself. */
    static sourceText = (type: cytoscape.NodeSingular): string => type.children().map((m) => m.data("properties.sourceText") ?? "").join("\n");
}
