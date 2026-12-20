import cytoscape from "cytoscape";
// @ts-ignore
import { nodeHasLabel } from '../utilities/utils.js';
import { EdgeData, composedEdgesMap } from "../graphPreProcessing/graphPreprocessor.js";
import { IRefactoringStrategy, RefactoringChangeSet } from "./IRefactoringStrategy.js";
import { ExtractStaticMembersSuggestion } from "./extractStaticMembersDetector.js";

const MEMBER_LEVEL = ["invokes", "instantiates", "typed", "parameterizes", "returns"];
const CLASS_LEVEL = MEMBER_LEVEL.map((label) => composedEdgesMap[label]);

/**
 * Moves the static members to a new class. The member-level edges of the moved members are recreated on the new members.
 * The class-level edges of every class whose members are involved are derived again from the member-level edges,
 * so that they stay consistent with them.
 */
export class ExtractStaticMembersStrategy implements IRefactoringStrategy<ExtractStaticMembersSuggestion> {

    apply(cy: cytoscape.Core, suggestion: ExtractStaticMembersSuggestion): RefactoringChangeSet {
        const sourceClass = cy.getElementById(suggestion.sourceClass);
        const newClassId = suggestion.newClassId;
        const simpleName = newClassId.split(".").pop()!;
        const changeSet: RefactoringChangeSet = {
            addedNodes: [], addedEdges: [], updatedNodes: [],
            removeEdgeIds: [], removeEdges: [], removeNodeIds: [],
            focus: newClassId,
            description: `Added class ${simpleName}`,
        };

        let container: cytoscape.NodeSingular = sourceClass;
        while (container.parent().nonempty() && nodeHasLabel(container, "Type")) {
            container = container.parent().first();
        }
        changeSet.addedNodes.push({
            id: newClassId, label: simpleName, name: simpleName,
            parent: nodeHasLabel(container, "Type") ? undefined : container.id(),
            labels: ["Type", "New"],
            properties: { kind: "class", simpleName, shortname: simpleName, name: newClassId },
        });
        changeSet.updatedNodes.push({ id: sourceClass.id(), newLabel: "Modified" });

        // Move the members
        const movedTo = new Map<string, string>();
        for (const id of suggestion.memberIds) {
            const member = cy.getElementById(id);
            const newId = newClassId + "." + member.data("properties.simpleName");
            movedTo.set(id, newId);
            changeSet.addedNodes.push({
                ...member.data(),
                id: newId, parent: newClassId,
                labels: [...member.data("labels").filter((l: string) => l !== "Modified"), "New"],
                properties: { ...member.data("properties"), visibility: "public" },
            });
            changeSet.removeNodeIds.push(id);
        }
        const newIdOf = (id: string) => movedTo.get(id) ?? id;

        // Recreate the member-level edges of the moved members
        const movedMembers = suggestion.memberIds.reduce((collection, id) => collection.union(cy.getElementById(id)), cy.collection());
        const recreated: EdgeData[] = [];
        movedMembers.connectedEdges().filter((e) => MEMBER_LEVEL.includes(e.data("label"))).forEach((edge) => {
            const source = newIdOf(edge.source().id()), target = newIdOf(edge.target().id());
            const label = edge.data("label");
            recreated.push({ id: `${source}-${label}-${target}`, interaction: label, label, group: "edges", source, target, labels: ["New"], properties: { weight: 1 } });
            changeSet.removeEdges.push(this.edgeData(edge));
        });
        changeSet.addedEdges.push(...recreated);

        // Derive the class-level edges of every class involved again
        const classOf = (node: cytoscape.NodeSingular): cytoscape.NodeSingular => node.empty() || nodeHasLabel(node, "Type") ? node : classOf(node.parent().first());
        const newIds = new Set([newClassId, ...movedTo.values()]);
        const classIdOf = (id: string) => newIds.has(id) ? newClassId : classOf(cy.getElementById(id)).id();
        const involved = new Set([sourceClass.id(), ...movedMembers.connectedEdges().filter((e) => MEMBER_LEVEL.includes(e.data("label"))).sources().map((n) => classOf(n).id())]);

        const derived = new Map<string, Set<string>>([[newClassId, new Set()]]);
        involved.forEach((id) => derived.set(id, new Set()));
        const addDerived = (source: string, label: string, target: string) => {
            const sourceClassId = classIdOf(source), targetClassId = classIdOf(target);
            if (sourceClassId !== targetClassId && derived.has(sourceClassId)) {
                derived.get(sourceClassId)!.add(`${composedEdgesMap[label]} ${targetClassId}`);
            }
        };
        involved.forEach((classId) => {
            const classNode = cy.getElementById(classId);
            classNode.union(classNode.children().filter((n) => !nodeHasLabel(n, "Type"))).outgoers().edges()
                .filter((e) => MEMBER_LEVEL.includes(e.data("label")) && e.source().data("properties.kind") !== "parameter" && !movedTo.has(e.source().id()))
                .forEach((e) => addDerived(e.source().id(), e.data("label"), newIdOf(e.target().id())));
        });
        recreated.filter((e) => cy.getElementById(e.source).data("properties.kind") !== "parameter")
            .forEach((e) => addDerived(e.source, e.label, e.target));

        derived.forEach((dependencies, classId) => {
            const existing = new Set<string>();
            cy.getElementById(classId).outgoers().edges().filter((e) => CLASS_LEVEL.includes(e.data("label"))).forEach((edge) => {
                const key = `${edge.data("label")} ${edge.target().id()}`;
                existing.add(key);
                if (!dependencies.has(key)) {
                    changeSet.removeEdges.push(this.edgeData(edge));
                    changeSet.removeEdgeIds.push(edge.id());
                }
            });
            dependencies.forEach((key) => {
                if (existing.has(key)) {
                    return;
                }
                const [label, target] = key.split(" ");
                changeSet.addedEdges.push({ id: `${classId}-${label}-${target}`, interaction: label, label, group: "edges", source: classId, target, labels: ["New"], properties: { weight: 1 } });
            });
        });

        return changeSet;
    }

    private edgeData(edge: cytoscape.EdgeSingular): EdgeData {
        return { id: edge.id(), interaction: edge.data("interaction"), label: edge.data("label"), group: "edges", source: edge.source().id(), target: edge.target().id() };
    }
}
