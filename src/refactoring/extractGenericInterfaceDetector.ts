import cytoscape from 'cytoscape';
// @ts-ignore
import { edgeHasLabel, nodeHasKind, nodeHasLabel } from '../utilities/utils.js';
import { ExtractInterfaceTransformation } from './extractInterfaceTransformation.js';

export interface ExtractGenericInterfaceSuggestion {
    kind: "extract-generic-interface";
    sourceClass: string;
    /** Class that gets the interface */
    targetClass: string;
    /** Classes of the SCC in the signatures of the interface methods. Each becomes a type parameter of the interface. */
    typeParameters: string[];
    description: string;
}

/**
 * Extract Generic Interface is Extract Interface, where the classes of the SCC that appear in the signatures of the
 * interface methods become type parameters: `interface IAccount<C> { List<ChargeRecord> charge(C ctx); }` and
 * `class Account implements IAccount<ChargeContext>`. The interface then no longer depends on these classes.
 * A class that uses the interface writes `IAccount<ChargeContext>` and so depends on the type arguments instead.
 * This removes the cycle `IX -> Y -> IX` that plain Extract Interface leaves when the methods of X accept or return Y.
 *
 * Type parameters are erased at runtime, so the behaviour does not change. The interface has no method bodies, so the type parameters need no bounds.
 *
 * The suggestion is skipped when the erased signatures clash, which Java rejects:
 * - two interface methods with the same name and the same parameter types after erasure, such as `m(A)` and `m(B)`
 * - an interface method that erases to `equals(Object)`
 * - an interface method that erases to the signature of another method of the class, since the class then gets a clashing bridge method
 */
export class ExtractGenericInterfaceDetector {
    private cy: cytoscape.Core;

    constructor(cy: cytoscape.Core) {
        this.cy = cy;
    }

    /** @param targetClasses classes for which Extract Interface is suggested */
    public detect(scc: string[], targetClasses: string[]): ExtractGenericInterfaceSuggestion[] {
        const suggestions: ExtractGenericInterfaceSuggestion[] = [];
        for (const classId of new Set(targetClasses)) {
            const targetClass = this.cy.getElementById(classId);
            const methods = ExtractGenericInterfaceDetector.interfaceMethods(targetClass);
            const typeParameters = new Set<string>();
            methods.outgoers().edges().filter((e) => edgeHasLabel(e, "returns") || edgeHasLabel(e, "parameterizes")).forEach((edge) => {
                const type = this.classOf(edge.target()).id();
                if (type !== classId && scc.includes(type)) {
                    typeParameters.add(type);
                }
            });
            if (typeParameters.size === 0 || this.erasureClash(targetClass, methods, [...typeParameters])) {
                continue;
            }

            const names = ExtractGenericInterfaceDetector.typeParameterNames([...typeParameters].map((id) => this.cy.getElementById(id).data("properties.simpleName") ?? id));
            const interfaceName = "I" + targetClass.data("label");
            const simpleName = (id: string) => this.cy.getElementById(id).data("properties.simpleName") ?? id;
            suggestions.push({
                kind: "extract-generic-interface",
                sourceClass: classId,
                targetClass: classId,
                typeParameters: [...typeParameters],
                description: `Extract generic interface ${interfaceName}<${names.join(", ")}> for class ${simpleName(classId)}, with ${[...typeParameters].map((id, i) => `${names[i]} = ${simpleName(id)}`).join(", ")}`,
            });
        }
        return suggestions;
    }

    /** The methods that Extract Interface moves to the interface */
    static interfaceMethods(targetClass: cytoscape.NodeSingular): cytoscape.NodeCollection {
        return targetClass.children().filter((child) => nodeHasKind(child, "method") && (ExtractInterfaceTransformation.MAKE_METHODS_PUBLIC || child.data("properties.visibility") === "public"));
    }

    /** One upper-case letter per type, numbered when letters repeat: ChargeContext, ChargeRule -> C1, C2 */
    static typeParameterNames(simpleNames: string[]): string[] {
        const letters = simpleNames.map((name) => (name.match(/[A-Z]/)?.[0] ?? "T"));
        return letters.map((letter, i) => letters.filter((l) => l === letter).length > 1 ? letter + (letters.slice(0, i + 1).filter((l) => l === letter).length) : letter);
    }

    private erasureClash(targetClass: cytoscape.NodeSingular, methods: cytoscape.NodeCollection, typeParameters: string[]): boolean {
        const matchesType = (parameter: string, typeId: string) => {
            const dotted = typeId.replace(/\$/g, ".");
            const name = parameter.replace(/\$/g, ".");
            return name === dotted || dotted.endsWith("." + name);
        };
        const signature = (method: cytoscape.NodeSingular, erase: boolean): string | null => {
            const match = method.id().match(/([^.#]+)\((.*)\)$/);
            if (!match) {
                return null;
            }
            const parameters = match[2] === "" ? [] : match[2].split(",").map((p) => p.trim().replace(/^Object(?=$|\[)/, "java.lang.Object"));
            const erased = parameters.map((p) => {
                const base = p.replace(/<.*>/, "").replace(/(\[\])+$/, "");
                const array = p.slice(p.replace(/(\[\])+$/, "").length);
                return erase && typeParameters.some((t) => matchesType(base, t)) ? "java.lang.Object" + array : p;
            });
            return `${match[1]}(${erased.join(",")})`;
        };

        const own = new Set<string>();
        targetClass.children().filter((n) => !nodeHasLabel(n, "Type")).forEach((n) => { const s = signature(n, false); if (s) own.add(s); });
        const seen = new Set<string>();
        let clash = false;
        methods.forEach((method) => {
            const original = signature(method, false), erased = signature(method, true);
            if (original === null || erased === null) {
                clash = true;
                return;
            }
            if (seen.has(erased) || erased === "equals(java.lang.Object)" || (erased !== original && own.has(erased))) {
                clash = true;
            }
            seen.add(erased);
        });
        return clash;
    }

    private classOf(node: cytoscape.NodeSingular): cytoscape.NodeSingular {
        return node.empty() || nodeHasLabel(node, "Type") ? node : this.classOf(node.parent().first());
    }
}
