import { RawGraphData, RawNodeData, RawEdgeData } from '././graphPreprocessor';

/**
 * This class is responsible for abstracting the graph data.
 * It creates extra edges inferred from existing relationships.
 * For example if a class encapsulates a method, and a method invokes another class then we can infer that the first class calls the second class.
 */
export class GraphAbtractizer {

    public abstractizeV2(pGraphData: RawGraphData): RawGraphData {
        const graphData: RawGraphData = JSON.parse(JSON.stringify(pGraphData));
        // Build a node dictionary and an edge dictionary from graphData
        const nodes: { [key: string]: RawNodeData } = Object.fromEntries(graphData.elements.nodes.map((node) => [node.data.id, node.data]));
        const edges: { [key: string]: RawEdgeData[] } = {};

        for (const edge of graphData.elements.edges) {
            const label = edge.data.label || edge.data.labels?.join() || "";
            if (!edges[label]) {
                edges[label] = [];
            }
            edges[label].push(edge.data);
        }

        /**
         * Helper: invert each edge in edgeList (reverse source & target).
         */
        const invert = (edgeList: RawEdgeData[]) => (edgeList || []).map(({ source, target, label, ...rest }) => ({
            source: target,
            target: source,
            label: `inv_${label}`,
            ...rest,
        }));

        /**
         * Helper: compose l1 and l2 such that each l1.target matches l2.source.
         * Multiplies 'weight' if present, aggregates them if source->target repeats.
         */
        const compose = function (l1: RawEdgeData[], l2: RawEdgeData[], newlabel?: string, addTargetProperties: boolean = false) {
            if (!Array.isArray(l1) || !Array.isArray(l2)) return [];

            // Create a map from l2's source -> list of { target, label, weight }
            const mapping = new Map();
            for (const { source, target, label, properties } of l2) {
                const weight = properties?.weight ?? 1;
                if (!mapping.has(source)) {
                    mapping.set(source, []);
                }
                mapping.get(source).push({ target, label, weight, properties });
            }

            // We'll aggregate weights when multiple edges share the same source->target
            const aggregatedEdges = new Map();

            // For each l1 edge, see if we can connect to any l2 target
            for (const { source: s1, target: t1, label, properties } of l1) {
                const weight1 = properties?.weight ?? 1;
                const matches = mapping.get(t1);
                if (matches) {
                    for (const { target: t2, label: l2label, weight: w2, properties: t2Properties } of matches) {
                        const newWeight = w2 * weight1;
                        const key = `${s1}-${t2}`; // Unique key for the final edge

                        if (!aggregatedEdges.has(key)) {
                            aggregatedEdges.set(key, {
                                id: s1 + "-" + newlabel + "-" + t2,
                                source: s1,
                                target: t2,
                                label: newlabel || `${label}-${l2label}`,
                                properties: addTargetProperties ? {...t2Properties, weight: newWeight} : { weight: newWeight },
                            });
                        } else {
                            // If we already have the same source->target, just add to its weight
                            aggregatedEdges.get(key).properties.weight += newWeight;
                        }
                    }
                }
            }

            return Array.from(aggregatedEdges.values());
        };

        /**
         * Helper: triple-compose rel1->rel2->(inverted rel1).
         * (Used in the original code for "calls".)
         */
        const lift = function (rel1: RawEdgeData[], rel2: RawEdgeData[], newlabel: string) {
            return compose(compose(rel1, rel2), invert(rel1), newlabel);
        };

        /**
         * Original logic: calls, constructs, holds, accepts, returns
         */
        const calls = lift(edges['encapsulates'] || [], edges['invokes'] || [], "calls").filter(
            (edge) => edge.source !== edge.target
        );
        const constructs = compose(edges['encapsulates'] || [], edges['instantiates'] || [], "constructs").filter(
            (edge) => edge.source !== edge.target
        );
        const holds = compose(edges['encapsulates'] || [], edges['typed'] || [], "holds").filter(
            (edge) => edge.source !== edge.target
        );
        const accepts = compose(edges['encapsulates'] || [], compose(invert(edges['parameterizes'] || []), edges['typed'] || []), "accepts").filter(
            (edge) => edge.source !== edge.target
        );
        const returns = compose(edges['encapsulates'] || [], edges['returns'] || [], "produces").filter(
            (edge) => edge.source !== edge.target
        );

        /**
         * Store on each class which other classes use its fields. The 'uses' edges themselves are not part of the abstract graph.
         */
        const usesField = (edges['uses'] || []).filter((edge) => nodes[edge.target]?.properties.kind === "field");
        lift(edges['encapsulates'] || [], usesField, "usesFieldsOf").filter(
            (edge) => edge.source !== edge.target && nodes[edge.target]
        ).forEach(({ source, target }) => {
            const properties = nodes[target].properties;
            properties.fieldUsers = [...(properties.fieldUsers ?? []), source];
        });

        /**
         * Store on each method, constructor and initializer which fields it uses, for refactorings that move fields.
         */
        usesField.filter((edge) => nodes[edge.source]).forEach(({ source, target }) => {
            const properties = nodes[source].properties;
            properties.usedFields = [...(properties.usedFields ?? []), target];
        });

        /**
         * Identify top-level classes by analyzing "contains" edges
         */
        const nestedClassSet = new Set(
            (edges['encloses'] || [])
                .filter((edge) => nodes[edge.source]?.labels.includes("Type"))
                .map((edge) => edge.target)
        );

        const topLevelClasses = Object.entries(nodes)
            .filter(([_, node]) => node.labels.includes("Type"))
            .map(([id]) => id)
            .filter((id) => !nestedClassSet.has(id));
        const topLevelClassSet = new Set(topLevelClasses);

        /**
         * Helper: extract top-level packages from an array of paths
         */
        function extractTopLevelPackages(data: string[][]): string[][] {
            // Remove the last element from each tuple -> get prefix
            const uniquePrefixes = new Set(data.map((item) => item.length > 1 ? item.slice(0, -1) : item));
            // console.log(uniquePrefixes)

            // Convert set to array and sort by length of the split arrays
            const sortedPrefixes = Array.from(uniquePrefixes)
                .sort((a, b) => a.length - b.length);

            const results: string[][] = [];

            for (const prefix of sortedPrefixes) {
                // Check if 'prefix' is already contained as a prefix in 'results'
                if (!results.some((existing) => prefix.slice(0, existing.length).toString() === existing.toString())) {
                    results.push(prefix);
                }
            }

            return results;
        }

        /**
         * Helper: find path from root to a target in a tree of edges
         */
        function findPathFromRoot(tree: RawEdgeData[], targetNode: string): string[] {
            const parentMap: { [key: string]: string } = {};
            for (const edge of tree) {
                parentMap[edge.target] = edge.source;
            }

            const path: string[] = [];
            let currentNode = targetNode;

            while (Object.hasOwn(parentMap, currentNode)) {
                path.push(currentNode);
                currentNode = parentMap[currentNode];
            }

            if (currentNode !== null) {
                path.push(currentNode);
            }

            path.reverse();
            return path;
        }

        const parameterizes = compose(invert(edges['parameterizes']) || [], edges['typed'] || [], "parameterizes", true).filter(
		    (edge) => edge.source !== edge.target
	    );

        /**
         * Identify top-level packages and remove them from "contains" if needed
         */
        const pkgWithClasses = new Set(
            (edges['encloses'] || [])
                .filter(
                    (edge) => {
                        return nodes[edge.source].labels.includes("Scope") &&
                        nodes[edge.target].labels.includes("Type");
                    }
                )
                .map((edge) => edge.source)
        );

        const pkgPaths: string[][] = Array.from(pkgWithClasses).map((pkgId) => findPathFromRoot(edges['encloses'], pkgId));
        // console.log('pkgPaths', pkgPaths);
        const topLevelPackages: string[][] = extractTopLevelPackages(pkgPaths);
        // console.log('topLevelPackages', topLevelPackages);
        const packagesToRemove = topLevelPackages.flatMap((pkg) => pkg.slice(0, -1));
        // console.log('packagesToRemove', packagesToRemove);

        let newContains = edges['encloses'] || [];
        if (topLevelPackages &&
            Array.isArray(topLevelPackages[0]) &&
            topLevelPackages[0].length > 1) {

            newContains = edges['encloses']
                .filter((edge) => !topLevelClassSet.has(edge.source))
                .filter(
                    (edge) => !packagesToRemove.includes(edge.source) && !packagesToRemove.includes(edge.target)
                );

            const components = topLevelPackages.map((pkg) => pkg[pkg.length - 1]);
            components.forEach((component) => {
                nodes[component].properties.name = nodes[component].properties.qualifiedName;
            });
        }

        /**
         * If there's no "nests" edge, build it for top-level classes
         */
        const nests = edges['nests'] ??
            (edges['encloses'] || [])
                .filter((edge) => topLevelClassSet.has(edge.source))
                .map((edge) => ({ ...edge, label: "nests" }));

        /**
         * Keep a helper to filter nodes by certain labels
         */
        const filterNodesByLabels = function (nodeObj: { [key: string]: RawNodeData }, labels: string[]): { [key: string]: RawNodeData } {
            return Object.entries(nodeObj).reduce((acc: { [key: string]: RawNodeData }, [key, object]) => {
                if (object.labels.some((lbl) => labels.includes(lbl))) {
                    acc[key] = object;
                }
                return acc;
            }, {});
        };

        /**
         * Helper: filter out nodes whose ids are in a blacklist
         */
        function filterNodesByIds(obj: { [key: string]: RawNodeData }, ids: string[]) {
            return Object.keys(obj).reduce((acc: { [key: string]: RawNodeData }, key) => {
                if (!ids.includes(key)) {
                    acc[key] = obj[key];
                }
                return acc;
            }, {});
        }

        /**
         * Build the "abstract" set of nodes (remove packages to remove)
         */
        const abstractNodes = filterNodesByIds(
            filterNodesByLabels(nodes, ["Scope", "Type", "Problem", "Operation", "Category", "Variable"]),
            packagesToRemove
        );

        // Remove "contains" edges if the source node has the label "Type"
        newContains = newContains.filter((edge) => {
            const sourceNode = abstractNodes[edge.source];
            // Keep the edge only if the source node doesn't exist in abstractNodes or doesn't have "Type"
            return !sourceNode || !sourceNode.labels.includes("Type");
        });

        // Object.values(abstractNodes).forEach((node) => {
        // 	if (node.labels.includes("Container") && node.labels.includes("Structure")) {
        // 		node.labels = node.labels.filter((label) => label !== "Container");
        // 	}
        // });
        /**
         * -----------------------------------------------------------------
         *  (1) and (2) NEW LOGIC for edges derived from "uses":
         *
         *   (1) (s1)-[:uses]->(v1:Variable)<-[:hasVariable]-(s2) => (s1)-[:accesses]->(s2)
         *   (2) (s1)-[:uses]->(o1:Operation)<-[:encapsulates]-(s2) => (s1)-[:calls]->(s2)
         *
         *   Then filter them to ensure both s1 and s2 are Structures.
         * -----------------------------------------------------------------
         */
        // "accesses" edges
        const usesHasVarInverted = invert(edges['encapsulates'] || []);
        const accesses = compose(edges['uses'] || [], usesHasVarInverted, "accesses").filter(
            (edge) => nodes[edge.source]?.labels.includes("Type") &&
                nodes[edge.target]?.labels.includes("Type") &&
                edge.source !== edge.target
        );

        // "calls" edges (from s1 uses an Operation that belongs to s2)
        const usesHasScriptInverted = invert(edges['encapsulates'] || []);
        const usesToCalls = compose(edges['uses'] || [], usesHasScriptInverted, "calls").filter(
            (edge) => nodes[edge.source]?.labels.includes("Type") &&
                nodes[edge.target]?.labels.includes("Type") &&
                edge.source !== edge.target
        );

        /**
         * (3) We maintain any existing edges from Structure to Structure as is.
         * The original code never removed them, so we’ll just keep them in the final set.
         */
        /**
         * Collect all final edges in an object so we can flatten them at the end
         * and produce a valid Cytoscape JSON structure.
         */
        const abstractEdges = {
            // Edges that the original code had
            encapsulates: edges['encapsulates'] || [],
            encloses: newContains || [],
            specializes: edges['specializes'] || [],
            nests: nests || [],
            calls: [...(calls || []), ...usesToCalls], // combine old + new "calls"
            constructs: constructs || [],
            holds: holds || [],
            accepts: accepts || [],
            returns: returns || [],

            invokes: edges['invokes'] || [],
            rawReturns: edges['returns'] || [],
            typed: edges['typed'] || [],
            parameterizes: parameterizes || [],
            instantiates: edges['instantiates'] || [],

            implements: edges['implements'] || [],
            succeeds: edges['succeeds'] || [],

            // The newly composed "accesses" edges
            accesses,
        };

        /**
         * Finally, remove edges referencing nodes we have removed (if any),
         * to keep the final graph consistent.
         */
        function cleanEdges(cyJson: RawGraphData) {
            const { nodes: myNodes, edges: myEdges } = cyJson.elements;
            const nodeIds = new Set(myNodes.map((n) => n.data.id));
            const validEdges = myEdges.filter(
                (e) => nodeIds.has(e.data.source) && nodeIds.has(e.data.target)
            );

            return {
                ...cyJson,
                elements: {
                    nodes: myNodes,
                    edges: validEdges,
                },
            };
        }

        /**
         * Build final Cytoscape structure
         */
        const abstractGraph: RawGraphData = {
            elements: {
                nodes: Object.values(abstractNodes).map((node) => ({ data: { ...node } })),
                edges: Object.values(abstractEdges)
                    .flat()
                    .map((edge) => ({ data: { ...edge } })),
            },
        };

        const clean = cleanEdges(abstractGraph);

        return clean;
    };
}