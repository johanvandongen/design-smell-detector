import { CollectionReturnValue } from "cytoscape"
// @ts-ignore
import { nodeHasLabel } from '../utilities/utils.js';

export abstract class NodeToggler {
    protected methods: { [key: string]: CollectionReturnValue } = {};
    protected variables: { [key: string]: CollectionReturnValue } = {}

    remove() {
        // Object.keys(this.methods).forEach((key) => this.methods[key].remove())
        // Object.keys(this.variables).forEach((key) => this.variables[key].remove())
        Object.keys(this.methods).forEach((key) => this.methods[key].nodes().forEach((n) => {n.style({visibility: 'hidden'})}))
        Object.keys(this.variables).forEach((key) => this.variables[key].nodes().forEach((n) => {n.style({visibility: 'hidden'})}))
    }
}

export class SCCNodeToggler extends NodeToggler {
    constructor(cy: cytoscape.Core) {
        super()
        cy.nodes('.CD-smell').forEach((clasz) => {
            this.methods[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Operation"))
            this.variables[clasz.id()] = clasz.children().filter((n) => nodeHasLabel(n, "Variable"))
        })
    }

    restore(scc: string[]) {
        const expandedClasses = new Set<string>()
        scc.forEach((id) => {
            if (Object.hasOwn(this.methods, id)) {
                expandedClasses.add(id)
                this.methods[id].restore();
                this.methods[id].style({visibility: 'visible'})
            }
            if (Object.hasOwn(this.variables, id)) {
                expandedClasses.add(id)
                this.variables[id].restore();
                this.variables[id].style({visibility: 'visible'})
            }
        });
        return expandedClasses
    }
}

export class PreviewNodeToggler extends NodeToggler{
    constructor(cy: cytoscape.Core) {
        super()
        cy.nodes().filter((n) => n.parent().data("labels") !== undefined && nodeHasLabel(n.parent(), "CD-smell") && !nodeHasLabel(n.parent(), "inspect")).remove() // TODO tidy up. Make sure nodes removed here are not included in the filters below which might currently be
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
        // Object.keys(this.methods).forEach((key) => this.methods[key].restore())
        // Object.keys(this.variables).forEach((key) => this.variables[key].restore())
        Object.keys(this.methods).forEach((key) => {this.methods[key].style({visibility: 'visible'})})
        Object.keys(this.variables).forEach((key) => {this.variables[key].style({visibility: 'visible'})})
        return new Set<string>([...Object.keys(this.methods), ...Object.keys(this.variables)])
    }
}
