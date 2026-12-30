import cytoscape from 'cytoscape';
import { CLASS_LEVEL_DEPENDENCIES } from '../smell-detection/graphService';

/**
 * Selects the edges wihtin SCCs to improve layout algorithm outcomes.
 *
 * Klay layout for example uses edges to position the classes. 
 * To prevent two SCCs from overlapping in the layout, this class selects only the edges within SCCs. 
 * This edge selection hopes to help the layout algorithm outcomes by selecting edges that hopefully keep classes within the same SCC positioned close together.
 */
export class SCCLayoutEdges {
    private cy: cytoscape.Core;
    private hiddenEdges: { [label: string]: cytoscape.CollectionReturnValue | null };
    private sccs: string[][];

    constructor(state: any) {
        this.cy = state.cy;
        this.hiddenEdges = state.hiddenEdges;
        this.sccs = state.stronglyConnectedComponents;
    }

    /** The class-level edges within each SCC, plus artificial edges for classes that would otherwise not be connected. */
    select(): cytoscape.CollectionReturnValue {
        const edgesInSCCs = this.edgesWithinSCCs();
        const artificialEdges = this.connectClassesPerPackage(edgesInSCCs);
        return edgesInSCCs.union(artificialEdges);
    }

    /** One edge per pair of classes and direction, also when the edge is currently hidden. */
    private edgesWithinSCCs(): cytoscape.CollectionReturnValue {
        const sccOfClass = new Map<string, number>();
        this.sccs.forEach((scc, index) => scc.forEach((id) => sccOfClass.set(id, index)));

        const foundPairs = new Set<string>();
        return this.classLevelEdges().filter((edge) => {
            const source: string = edge.data('source');
            const target: string = edge.data('target');
            const pair = `${source}->${target}`;
            const isWithinSCC = sccOfClass.has(source) && sccOfClass.get(source) === sccOfClass.get(target);
            if (!isWithinSCC || foundPairs.has(pair) || !this.isInGraph(source) || !this.isInGraph(target)) {
                return false;
            }
            foundPairs.add(pair);
            return true;
        });
    }

    private classLevelEdges(): cytoscape.CollectionReturnValue {
        let edges = this.cy.collection();
        for (const label of CLASS_LEVEL_DEPENDENCIES) {
            edges = edges.union(this.cy.edges(`[label = "${label}"]`));
            const hidden = this.hiddenEdges[label];
            if (hidden) {
                edges = edges.union(hidden);
            }
        }
        return edges;
    }

    private isInGraph(id: string): boolean {
        return this.cy.getElementById(id).nonempty();
    }

    /**
     * When an SCC spans packages, its classes within one package may only be
     * connected through another package. Artificial edges keep those classes together (used for the layout).
     */
    private connectClassesPerPackage(edges: cytoscape.CollectionReturnValue): cytoscape.CollectionReturnValue {
        const adjacencyList = this.createAdjacencyList(edges);
        let artificialEdges = this.cy.collection();
        for (const scc of this.sccs) {
            for (const classes of this.groupByPackage(scc)) {
                const [firstGroup, ...otherGroups] = this.connectedGroups(classes, adjacencyList);
                // If classes in an scc are connected within their package, othergroups will be empty, if not, it means we need to connect them with artificial edges to keep them together
                for (const group of otherGroups) {
                    artificialEdges = artificialEdges.union(this.createArtificialEdge(firstGroup[0], group[0]));
                }
            }
        }
        return artificialEdges;
    }

    private createAdjacencyList(edges: cytoscape.CollectionReturnValue): Map<string, string[]> {
        const adjacencyList = new Map<string, string[]>();
        const addNeighbour = (id: string, neighbour: string) => {
            adjacencyList.set(id, [...(adjacencyList.get(id) ?? []), neighbour]);
        };
        edges.forEach((edge) => {
            addNeighbour(edge.data('source'), edge.data('target'));
            addNeighbour(edge.data('target'), edge.data('source'));
        });
        return adjacencyList;
    }

    private groupByPackage(scc: string[]): string[][] {
        const classesPerPackage = new Map<string | undefined, string[]>();
        for (const id of scc.filter((id) => this.isInGraph(id))) {
            const packageId = this.cy.getElementById(id).parent().first().id();
            classesPerPackage.set(packageId, [...(classesPerPackage.get(packageId) ?? []), id]);
        }
        return Array.from(classesPerPackage.values());
    }

    /** Splits the classes into groups that are connected without leaving the given classes. */
    private connectedGroups(classes: string[], adjacencyList: Map<string, string[]>): string[][] {
        const unvisited = new Set(classes);
        const groups: string[][] = [];
        for (const start of classes) {
            if (!unvisited.delete(start)) continue;
            const group = [start];
            for (const id of group) { // The group grows while looping, until all connected classes are found
                for (const neighbour of adjacencyList.get(id) ?? []) {
                    if (unvisited.delete(neighbour)) {
                        group.push(neighbour);
                    }
                }
            }
            groups.push(group);
        }
        return groups;
    }

    /** The edge is removed right away: the layout can still use it, but it is never drawn or included in SCC detection. */
    private createArtificialEdge(source: string, target: string): cytoscape.CollectionReturnValue {
        return this.cy.add({ group: 'edges', data: { source, target, label: 'layout' } }).remove();
    }
}
