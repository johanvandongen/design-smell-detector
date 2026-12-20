import cytoscape from "cytoscape";
// @ts-ignore
import { nodeHasLabel } from '../utilities/utils.js';
import { EdgeData, composedEdgesMap } from "../graphPreProcessing/graphPreprocessor.js";
import { IRefactoringStrategy, RefactoringChangeSet } from "./IRefactoringStrategy.js";
import { ExtractInterfaceTransformation } from "./extractInterfaceTransformation.js";
import { ExtractGenericInterfaceDetector, ExtractGenericInterfaceSuggestion } from "./extractGenericInterfaceDetector.js";

const MEMBER_LEVEL = ["invokes", "instantiates", "typed", "parameterizes", "returns"];
const CLASS_LEVEL = MEMBER_LEVEL.map((label) => composedEdgesMap[label]);

/**
 * Applies Extract Interface, and then:
 * - removes the dependencies of the interface methods on the type parameter classes, since their signatures use type variables instead
 * - adds a dependency on every type argument to each member that declares the interface as a type (`IX<A, B>`), with the same edge type
 * - adds a `typed` dependency on every type argument to each member of another class that calls an interface method,
 *   since it may declare a local variable of type `IX<A, B>`, which the graph does not record
 * The class-level edges of every class involved are then derived again from the member-level edges.
 */
export class ExtractGenericInterfaceStrategy implements IRefactoringStrategy<ExtractGenericInterfaceSuggestion> {

    apply(cy: cytoscape.Core, suggestion: ExtractGenericInterfaceSuggestion): RefactoringChangeSet {
        const { changeSet, interfaceId } = ExtractInterfaceTransformation.apply(cy, {
            kind: "extract-interface", sourceClass: suggestion.sourceClass, targetClass: suggestion.targetClass, description: "",
        });
        const typeParameters = new Set(suggestion.typeParameters);
        const classOf = (node: cytoscape.NodeSingular): cytoscape.NodeSingular => node.empty() || nodeHasLabel(node, "Type") ? node : classOf(node.parent().first());
        const interfaceMembers = new Set([interfaceId, ...changeSet.addedNodes.filter((n) => n.parent === interfaceId).map((n) => n.id)]);
        const classIdOf = (id: string) => interfaceMembers.has(id) ? interfaceId : classOf(cy.getElementById(id)).id();
        const isMemberLevel = (e: EdgeData) => MEMBER_LEVEL.includes(e.interaction);

        // Class-level edges are derived again below
        const classLevelIds = new Set(cy.edges().filter((e) => CLASS_LEVEL.includes(e.data("label"))).map((e) => e.id()));
        changeSet.addedEdges = changeSet.addedEdges.filter((e) => isMemberLevel(e) || !CLASS_LEVEL.includes(e.interaction));
        changeSet.removeEdges = changeSet.removeEdges.filter((e) => !classLevelIds.has(e.id!));
        changeSet.removeEdgeIds = changeSet.removeEdgeIds.filter((id) => !classLevelIds.has(id));

        // The interface methods use type variables instead of the type parameter classes
        changeSet.addedEdges = changeSet.addedEdges.filter((e) => !(interfaceMembers.has(e.source) && typeParameters.has(classIdOf(e.target))));

        // Users of the interface give the type arguments
        const typeArgumentEdges: EdgeData[] = [];
        const addTypeArguments = (source: string, label: string) => typeParameters.forEach((target) => {
            const id = `${source}-${label}-${target}`;
            if (!typeArgumentEdges.some((e) => e.id === id) && cy.getElementById(id).empty()) {
                typeArgumentEdges.push({ id, interaction: label, label, group: "edges", source, target, labels: ["New"], properties: { weight: 1 } });
            }
        });
        changeSet.addedEdges.filter((e) => isMemberLevel(e) && interfaceMembers.has(e.target) && !interfaceMembers.has(e.source)).forEach((edge) => {
            if (edge.interaction === "invokes") {
                if (classIdOf(edge.source) !== suggestion.targetClass) {
                    addTypeArguments(edge.source, "typed");
                }
            } else {
                addTypeArguments(edge.source, edge.interaction);
            }
        });
        changeSet.addedEdges.push(...typeArgumentEdges);

        // Derive the class-level edges of every class involved again
        const removedIds = new Set([...changeSet.removeEdges.map((e) => e.id), ...changeSet.removeEdgeIds]);
        const addedMemberLevel = changeSet.addedEdges.filter(isMemberLevel);
        const involved = new Set([suggestion.targetClass, interfaceId,
            ...addedMemberLevel.map((e) => classIdOf(e.source)),
            ...cy.edges().filter((e) => removedIds.has(e.id()) && MEMBER_LEVEL.includes(e.data("label"))).sources().map((n) => classOf(n).id())]);

        const derived = new Map<string, Set<string>>();
        involved.forEach((id) => derived.set(id, new Set()));
        const addDerived = (source: string, label: string, target: string) => {
            const sourceClassId = classIdOf(source), targetClassId = classIdOf(target);
            if (sourceClassId !== targetClassId && derived.has(sourceClassId)) {
                derived.get(sourceClassId)!.add(`${composedEdgesMap[label]} ${targetClassId}`);
            }
        };
        involved.forEach((classId) => {
            const classNode = cy.getElementById(classId);
            if (classNode.empty()) {
                return;
            }
            classNode.union(classNode.children().filter((n) => !nodeHasLabel(n, "Type"))).outgoers().edges()
                .filter((e) => MEMBER_LEVEL.includes(e.data("label")) && e.source().data("properties.kind") !== "parameter" && !removedIds.has(e.id()))
                .forEach((e) => addDerived(e.source().id(), e.data("label"), e.target().id()));
        });
        addedMemberLevel.filter((e) => interfaceMembers.has(e.source) || cy.getElementById(e.source).data("properties.kind") !== "parameter")
            .forEach((e) => addDerived(e.source, e.interaction, e.target));

        derived.forEach((dependencies, classId) => {
            const existing = new Set<string>();
            cy.getElementById(classId).outgoers().edges().filter((e) => CLASS_LEVEL.includes(e.data("label"))).forEach((edge) => {
                const key = `${edge.data("label")} ${edge.target().id()}`;
                existing.add(key);
                if (!dependencies.has(key)) {
                    changeSet.removeEdges.push({ id: edge.id(), interaction: edge.data("interaction"), label: edge.data("label"), group: "edges", source: edge.source().id(), target: edge.target().id() });
                    changeSet.removeEdgeIds.push(edge.id());
                }
            });
            dependencies.forEach((key) => {
                if (!existing.has(key)) {
                    const [label, target] = key.split(" ");
                    changeSet.addedEdges.push({ id: `${classId}-${label}-${target}`, interaction: label, label, group: "edges", source: classId, target, labels: ["New"], properties: { weight: 1 } });
                }
            });
        });

        const names = ExtractGenericInterfaceDetector.typeParameterNames(suggestion.typeParameters.map((id) => cy.getElementById(id).data("properties.simpleName") ?? id));
        changeSet.description = `Added interface ${interfaceId}<${names.join(", ")}>`;
        return changeSet;
    }
}
