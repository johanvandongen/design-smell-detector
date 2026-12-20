import cytoscape from 'cytoscape';
// @ts-ignore
import { edgeHasLabel, nodeHasKind, nodeHasLabel } from '../utilities/utils.js';

export interface ExtractStaticMembersSuggestion {
    kind: "extract-static-members";
    /** Class that loses the static members */
    sourceClass: string;
    /** Class in the SCC whose calls to sourceClass the extraction is based on */
    targetClass: string;
    /** Static methods and static fields of sourceClass that move to the new class */
    memberIds: string[];
    newClassId: string;
    description: string;
}

/**
 * Extract Static Members moves a group of static methods and static fields of a class into a new class.
 * A static member has no `this`, so moving it only changes how it is referenced: `S.m()` becomes `SStatics.m()`.
 *
 * The group starts with the static methods that one other class in the SCC calls, and grows until it is self-contained:
 * - static methods of the class that a moved method calls move too
 * - static fields that a moved method uses move too, and so does every other member of the class that uses such a field
 *
 * The suggestion is skipped when the moved code would still need the class in a way that the graph does not record,
 * because the preview would then show a cycle as removed while it is not:
 * - a moved method uses an instance field, an enum constant, or a static field that an instance member also uses
 * - a constructor or initializer uses a moved field
 * - the source text refers to the class in another way, for example `S.class`, `S.values()` or a nested class `S.Inner`
 * - a moved method is synchronized, since it would then lock on another class object
 * Enums are skipped as a whole, because their static methods often use the implicit `values()` and `valueOf()`.
 */
export class ExtractStaticMembersDetector {
    private cy: cytoscape.Core;

    constructor(cy: cytoscape.Core) {
        this.cy = cy;
    }

    public detect(scc: string[]): ExtractStaticMembersSuggestion[] {
        const suggestions: ExtractStaticMembersSuggestion[] = [];
        const found = new Set<string>();
        for (const classId of scc) {
            const sourceClass = this.cy.getElementById(classId);
            if (nodeHasKind(sourceClass, "enum")) {
                continue;
            }

            // Static methods of the source class per calling class in the SCC
            const calledBy = new Map<string, Set<string>>();
            this.staticMethods(sourceClass).forEach((method) => {
                method.incomers().edges().filter((e) => edgeHasLabel(e, "invokes")).forEach((edge) => {
                    const caller = this.classOf(edge.source()).id();
                    if (caller !== classId && scc.includes(caller)) {
                        calledBy.set(caller, (calledBy.get(caller) ?? new Set()).add(method.id()));
                    }
                });
            });

            for (const [caller, methods] of calledBy) {
                const memberIds = this.closure(sourceClass, [...methods]);
                const key = classId + ":" + memberIds?.sort().join(",");
                if (memberIds === null || found.has(key)) {
                    continue;
                }
                found.add(key);
                const newClassId = this.newClassId(sourceClass);
                const names = memberIds.map((id) => this.memberName(this.cy.getElementById(id)));
                suggestions.push({
                    kind: "extract-static-members",
                    sourceClass: classId,
                    targetClass: caller,
                    memberIds,
                    newClassId,
                    description: `Extract static members of ${sourceClass.data("properties.simpleName")} used by ${this.cy.getElementById(caller).data("properties.simpleName")} into new class ${this.simpleName(newClassId)}: ${names.join(", ")}`,
                });
            }
        }
        return suggestions;
    }

    /** Returns the self-contained group of static members, or null if the group cannot be moved */
    private closure(sourceClass: cytoscape.NodeSingular, seed: string[]): string[] | null {
        const moved = new Set(seed);
        const members = sourceClass.children().filter((n) => !nodeHasLabel(n, "Type"));
        const queue = [...seed];
        while (queue.length > 0) {
            const member = this.cy.getElementById(queue.pop()!);
            const add = (id: string) => { if (!moved.has(id)) { moved.add(id); queue.push(id); } };

            if (nodeHasKind(member, "field")) {
                // Every member of the class that uses the field must move with it
                for (const user of members.filter((m) => (m.data("properties.usedFields") ?? []).includes(member.id())).toArray()) {
                    if (!nodeHasKind(user, "static method")) {
                        return null;
                    }
                    add(user.id());
                }
                continue;
            }

            if (/\bsynchronized\b/.test(this.declaration(member))) {
                return null;
            }
            member.outgoers().edges().filter((e) => edgeHasLabel(e, "invokes")).forEach((edge) => {
                const callee = edge.target();
                if (nodeHasKind(callee, "static method") && callee.parent().first().id() === sourceClass.id()) {
                    add(callee.id());
                }
            });
            for (const fieldId of member.data("properties.usedFields") ?? []) {
                const field = this.cy.getElementById(fieldId);
                if (field.parent().first().id() !== sourceClass.id()) {
                    continue;
                }
                if (!this.isStaticField(field, sourceClass)) {
                    return null;
                }
                add(fieldId);
            }
        }

        const movedIds = [...moved];
        return this.onlyKnownReferences(sourceClass, movedIds) ? movedIds : null;
    }

    /**
     * The source text writes references to members of the class as `<qualified name>.<member>`.
     * Each one must be to a member that moves, or to a method that the graph records as called.
     */
    private onlyKnownReferences(sourceClass: cytoscape.NodeSingular, movedIds: string[]): boolean {
        const qualifiedName = sourceClass.id().replaceAll("$", ".");
        const reference = new RegExp(`(?<![\\w.$])${qualifiedName.replaceAll(".", "\\.")}\\.([\\w$]+)`, "g");
        const movedNames = new Set(movedIds.map((id) => this.memberName(this.cy.getElementById(id))));
        return movedIds.every((id) => {
            const member = this.cy.getElementById(id);
            const calledNames = new Set(member.outgoers().edges().filter((e) => edgeHasLabel(e, "invokes") && e.target().parent().first().id() === sourceClass.id()).targets().map((n) => this.memberName(n)));
            return [...(member.data("properties.sourceText") ?? "").matchAll(reference)].every(([, name]) => movedNames.has(name) || calledNames.has(name));
        });
    }

    private staticMethods(sourceClass: cytoscape.NodeSingular) {
        return sourceClass.children().filter((n) => nodeHasKind(n, "static method") && this.memberName(n) !== "main");
    }

    private isStaticField(field: cytoscape.NodeSingular, sourceClass: cytoscape.NodeSingular): boolean {
        if (!nodeHasKind(field, "field")) {
            return false;
        }
        // Fields of an interface are implicitly static
        return nodeHasKind(sourceClass, "interface") || /\bstatic\b/.test(this.declaration(field));
    }

    /** Modifiers and name of a member, without its initializer or body */
    private declaration(member: cytoscape.NodeSingular): string {
        return (member.data("properties.sourceText") ?? "").split(/[=({]/)[0];
    }

    private memberName(member: cytoscape.NodeSingular): string {
        return (member.data("properties.simpleName") ?? "").split("(")[0];
    }

    private classOf(node: cytoscape.NodeSingular): cytoscape.NodeSingular {
        return node.empty() || nodeHasLabel(node, "Type") ? node : this.classOf(node.parent().first());
    }

    private simpleName(id: string): string {
        return id.split(".").pop()!;
    }

    /** The new class is a top-level class in the package of the source class */
    private newClassId(sourceClass: cytoscape.NodeSingular): string {
        let container = sourceClass;
        while (container.parent().nonempty() && nodeHasLabel(container, "Type")) {
            container = container.parent().first();
        }
        const prefix = nodeHasLabel(container, "Type") ? "" : container.id() + ".";
        const base = prefix + sourceClass.data("properties.simpleName") + "Statics";
        let id = base;
        for (let i = 2; this.cy.getElementById(id).nonempty(); i++) {
            id = base + i;
        }
        return id;
    }
}
