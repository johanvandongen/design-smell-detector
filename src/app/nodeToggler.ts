import cytoscape, { CollectionReturnValue } from "cytoscape"
// @ts-ignore
import { nodeHasLabel } from '../utilities/utils.js';

/** This class is responible for toggling nodes within a class (i.e. methods and fields) on and off*/
export abstract class NodeToggler {
    private toggleStrategy: "remove" | "hide" = "remove"; // Two strategies so it can be configured easily, both approaches have their downsides atm, so its a trade-off (remove strategy results in awkward layout atm when nodes are toggled on)
    protected cy;
    protected methods: { [key: string]: CollectionReturnValue } = {};
    protected variables: { [key: string]: CollectionReturnValue } = {};
    private removedEdges: CollectionReturnValue;

    constructor(cy: cytoscape.Core) {
        this.cy = cy
        this.removedEdges = cy.collection();
    }

    /** Shows the methods and fields of the classes to expand, and returns the ids of those classes. */
    abstract restore(scc: string[]): Set<string>;

    toggleNodesOff() {
        if (this.toggleStrategy === "remove") {
            const nodes = this.getAllNodes();
            const edges = nodes.connectedEdges().remove(); // returns none atm (was populated when this function was called in setHideMethods now those edges are stored in hiddenEdges)
            this.removedEdges = this.removedEdges.union(edges);

            Object.keys(this.methods).forEach((key) => this.methods[key].remove())
            Object.keys(this.variables).forEach((key) => this.variables[key].remove())
        } else {
            Object.keys(this.methods).forEach((key) => this.methods[key].nodes().forEach((n) => {n.style({visibility: 'hidden'})}))
            Object.keys(this.variables).forEach((key) => this.variables[key].nodes().forEach((n) => {n.style({visibility: 'hidden'})}))
        }
        this.removeExpandClassAndLabel(this.getAllClassIds())
    }

    public toggleAllOn() {
        this.toggleNodesOn(this.getAllNodes())
    }

    toggleNodesOn(elements: CollectionReturnValue) {
        if (this.toggleStrategy === "remove") {
            elements.restore()

            const restorableEdges = this.removedEdges.filter((edge) => {
                const sourceExists = this.cy.getElementById(edge.data("source")).length > 0;
                const targetExists = this.cy.getElementById(edge.data("target")).length > 0;

                return sourceExists && targetExists;
            });
            restorableEdges.restore();
            this.removedEdges = this.removedEdges.not(restorableEdges);
        } else {
            elements.forEach((ele) => {ele.style({visibility: 'visible'})})
        }
    }

    public getRemovedEdges(): cytoscape.EdgeCollection {
        return this.removedEdges.edges()
    }

    public getRemovedEdgeLabels() {
        const result = this.removedEdges.reduce((acc, curr) => {if (curr.data("label")) {acc.add(curr.data("label"))}; return acc}, new Set<string>()) 
        return result
    }

    public getAllNodes(): CollectionReturnValue {
        return Object.values(this.methods).reduce((total, curr) => total.union(curr), this.cy.collection()).union(Object.values(this.variables).reduce((total, curr) => total.union(curr), this.cy.collection()))
    }

    protected getAllClassIds(): Set<string> {
        return new Set<string>([...Object.keys(this.methods), ...Object.keys(this.variables)])
    }

    protected addExpandClassAndLabel(elementIds: Set<string>): void {
        elementIds.forEach((id) => {
            const ele = this.cy.getElementById(id)
            ele.data("labels").push("Expanded")
            ele.addClass("Expanded")
        })
    }

    private removeExpandClassAndLabel(elementIds: Set<string>): void {
        elementIds.forEach((key) => {
            const ele = this.cy.getElementById(key)
            if (ele.data("labels")) {
                const newLabels = ele.data("labels").filter((l: string) => l !== "Expanded")
                ele.data("labels", newLabels);
                ele.removeClass("Expanded")
            }
        })
    }
}

export class SCCNodeToggler extends NodeToggler {
    constructor(cy: cytoscape.Core) {
        super(cy)
        cy.nodes('.CD-smell').forEach((clasz) => {
            this.methods[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Operation"))
            this.variables[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Variable"))
        })
    }

    update(cy: cytoscape.Core) {
        // Remove all elements that are no longer cyclic
        this.getAllClassIds().forEach((id) => {
            const classLabels = cy.getElementById(id).data("labels")
            if (classLabels && !classLabels.includes("CD-smell")) {
                this.methods[id].connectedEdges().remove()
                this.variables[id].connectedEdges().remove()
                this.methods[id].remove()
                this.variables[id].remove()
                delete this.methods[id]
                delete this.variables[id]
            }
        })
        // Add new cyclic classes
        cy.nodes('.CD-smell').forEach((clasz) => {
            if (!Object.hasOwn(this.methods, clasz.id())) {
                this.methods[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Operation"))
            }
            if (!Object.hasOwn(this.variables, clasz.id())) {
                this.variables[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Variable"))
            }
        })
    }

    restore(scc: string[]) {
        const expandedClasses = new Set<string>()
        scc.forEach((id) => {
            if (Object.hasOwn(this.methods, id)) {
                expandedClasses.add(id)
                super.toggleNodesOn(this.methods[id])
            }
            if (Object.hasOwn(this.variables, id)) {
                expandedClasses.add(id)
                super.toggleNodesOn(this.variables[id])
            }
        });
        this.addExpandClassAndLabel(expandedClasses);
        return expandedClasses
    }
}

export class PreviewNodeToggler extends NodeToggler{
    constructor(cy: cytoscape.Core) {
        super(cy)
        cy.nodes().filter((n) => n.parent().data("labels") !== undefined && !nodeHasLabel(n, "Modified") && !nodeHasLabel(n, "New") && nodeHasLabel(n.parent(), "CD-smell") && !nodeHasLabel(n.parent(), "inspect")).remove() // TODO tidy up. Make sure nodes removed here are not included in the filters below which might currently be
        cy.nodes().filter((n) => nodeHasLabel(n, "Variable") && (nodeHasLabel(n, 'Modified') || nodeHasLabel(n, "New") || nodeHasLabel(n.parent(), "inspect"))).forEach((n) => {
            const parentId = n.parent().first().id()
                if (!Object.hasOwn(this.variables, parentId)) {
                    this.variables[parentId] = cy.collection();
                }
                this.variables[parentId] = this.variables[parentId].union(n)
            }
        )
        cy.nodes().filter((n) => nodeHasLabel(n, "Operation") && (nodeHasLabel(n, 'Modified') || nodeHasLabel(n, "New") || nodeHasLabel(n.parent(), "inspect"))).forEach((n) => {
            const parentId = n.parent().first().id()
                if (!Object.hasOwn(this.methods, parentId)) {
                    this.methods[parentId] = cy.collection();
                }
                this.methods[parentId] = this.methods[parentId].union(n)
            }
        )
    }


    restore() {
        Object.keys(this.methods).forEach((key) => super.toggleNodesOn(this.methods[key]))
        Object.keys(this.variables).forEach((key) => super.toggleNodesOn(this.variables[key]))
        this.addExpandClassAndLabel(this.getAllClassIds())
        return this.getAllClassIds()
    }
}
