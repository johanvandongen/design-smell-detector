import { $, $all, h, on, r, toJson, toText } from '../utilities/shorthands.js';

export function createUiAdapter() {
    const downSvg = `<svg width="800px" height="800px" viewBox="0 0 25 25" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M17 10.5L12.5 15L8 10.5" stroke="#121923" stroke-width="1.2"/></svg>`//h('img', {src: "../../img/chevron-down.svg", class: 'description-icon'})
    const upSvg = `<svg width="800px" height="800px" viewBox="0 0 25 25" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 14.5L12.5 10L17 14.5" stroke="#121923" stroke-width="1.2"/></svg>`
	return {
		$,
		$all,
		on,
		h,
		r,
		toJson,
		toText,
		setFilename(text) {
			$('#filename').textContent = text;
		},
		bindTabs(tabBarId) {
			const tablinks = $all(`${tabBarId} .tablink`);
			on('click', tablinks, (event) => {
				tablinks.forEach((t) => t.classList.remove('active'));
				event.target.classList.add('active');
				const selectedTab = event.target.getAttribute('data-tab');
                tablinks.forEach((t) => $(`[id="${t.getAttribute('data-tab')}"]`).style.display = 'none')
				$(`[id="${selectedTab}"]`).style.display = 'block';
			});
		},
			renderRelationshipToggles(elementId, edgeLabelsByCategory, handlers) {
                const customCategoryOrder = ["direct", "composed", "other"]
                const customSort = (a, b) => customCategoryOrder.indexOf(a) - customCategoryOrder.indexOf(b)
                r(`${elementId} .reltab`, [
                    h('thead', {}, [
                        h('tr', {}, [
                            h('th', {}, ['Edge Type']),
                            h('th', {}, ['└']),
                            h('th', {}, ['╰']),
                            h('th', {}, ['Action']),
                        ]),
                    ]),
                    ...Object.keys(edgeLabelsByCategory).sort(customSort).flatMap((category) => (
                        [
                            h('tr', {}, [h('b', {}, category + " edges")]),
                            ...edgeLabelsByCategory[category].map((edgeLabel) => 
                                h('tr', {}, [
                                    h('td', {}, [
                                        h('label', { for: edgeLabel }, [
                                            h('input', {
                                                type: 'checkbox',
                                                id: edgeLabel,
                                                name: 'showrels',
                                                value: edgeLabel,
                                                class: 'edgeLabels',
                                            }, [], {
                                                change: (event) => handlers.onToggleEdge(event.target),
                                            }, (e) => {
                                                e.checked = ['calls'].includes(edgeLabel);
                                            }),
                                            edgeLabel,
                                        ]),
                                    ]),
                                    h('td', {}, [
                                        h('input', {
                                            type: 'radio',
                                            id: `${edgeLabel}-ort`,
                                            name: edgeLabel,
                                            value: 'taxi',
                                            title: 'Orthogonal',
                                        }, [], {
                                            change: (event) => handlers.onLineBend(event.target),
                                        }),
                                    ]),
                                    h('td', {}, [
                                        h('input', {
                                            type: 'radio',
                                            id: `${edgeLabel}-bez`,
                                            name: edgeLabel,
                                            value: 'bezier',
                                            title: 'Bezier',
                                        }, [], {
                                            change: (event) => handlers.onLineBend(event.target),
                                        }, (e) => {
                                            e.checked = true;
                                        }),
                                    ]),
                                    h('td', {}, [
                                        h('button', {
                                            class: 'sidebar',
                                            id: `${edgeLabel}-lift`,
                                            value: edgeLabel,
                                            title: 'Lift edges',
                                        }, ['⬆'], {
                                            click: (event) => handlers.onLift(event.target.value),
                                        }),
                                        ' ',
                                        h('button', {
                                            class: 'sidebar',
                                            id: `${edgeLabel}-lower`,
                                            value: edgeLabel,
                                            title: 'Lower edges',
                                        }, ['⬇'], {
                                            click: (event) => handlers.onLower(event.target.value),
                                        }),
                                    ]),
                                ]),
                            )
                        ]
                    ))
                    ]
                )
            },
			renderColoringModes(modes) {
				r('#coloring-options', modes.map((mode, idx) => h('div', {}, [
					h('label', { for: `coloring-${mode.id}`, class: 'coloringlabel' }, [
						h('input', {
							type: 'radio',
							id: `coloring-${mode.id}`,
							name: 'coloring',
							value: mode.scratchKey || mode.id,
							class: 'coloring-input',
						}, [], {}, (input) => {
							input.checked = idx === 0;
						}),
						mode.label,
					]),
				])));
			},
            /** @param handlers inspect(idx) and stopInspecting() */
            listCyclicDependencies(cycles, handlers) {
                r('#menu-cycles', [
                        h('h2', {}, ['Cyclic Dependencies']),
                        h('ul', {}, cycles.map((cycle, idx) => 
                            h('li', {class: 'selectable-list-item'}, [
                                h('h3', {}, `Cycle ${idx + 1}`),
                                h('p', {}, `${cycle.join(' -> ')}`),
                                h('button', {}, 'Inspect', { click: () => handlers.inspect(idx) }),
                                h('button', { class: 'stop-inspecting' }, 'Stop inspecting', { click: () => handlers.stopInspecting() }),
                            ])
                        )),
                    ]);
            },
            /** Marks the inspected cycle in the list. @param idx null when no cycle is inspected */
            markInspectedCycle(idx) {
                $all('#menu-cycles .selectable-list-item').forEach((item, itemIdx) => {
                    item.classList.toggle('active', itemIdx === idx);
                    if (itemIdx === idx) {
                        item.scrollIntoView({ block: 'nearest' });
                    }
                });
            },
            /** Shows in the info panel, below the name of the selected node, which cycle the node is in. */
            renderCycleInNodePanel({ cycleIndex, cycleSize, isInspected }, handlers) {
                this.removeCycleInNodePanel();
                const button = isInspected
                    ? h('button', {}, 'Stop inspecting', { click: () => handlers.stopInspecting() })
                    : h('button', {}, 'Inspect cycle', { click: () => handlers.inspect(cycleIndex) });
                const section = h('div', { id: 'info-cycle' }, [
                    h('p', {}, `Part of cycle ${cycleIndex + 1} (${cycleSize} classes)`),
                    button,
                ]);
                $('#infobody h2').after(section);
            },
            removeCycleInNodePanel() {
                $('#info-cycle')?.remove();
            },
            isCycleInNodePanelShown() {
                return $('#info-cycle') !== null;
            },
            listScopes(elementId, scopes, defaultSelected, handlers) {
                let toggledNodesShown = false;
                
                const toggleNodesText = h('span', {}, "Show method and fields")
                r(`${elementId} .menu-scope`, [
                    h('h2', {}, ['Cycle Inspection Controls']),
                    h('label', {}, [
                        h('input', {
                            type: 'checkbox',
                            name: 'scope',
                            value: true,
                        }, [], {
                            change: (event) => {
                                toggledNodesShown = !toggledNodesShown;
                                toggleNodesText.innerHTML = toggledNodesShown ? "Hide method and fields" : "Show method and fields"
                                handlers.toggleNodes(event.target.checked)
                            },
                        }, (e) => {
                            e.checked = false;
                        }),
                        toggleNodesText
                    ]),
                    h('p', {class: `scopes-text`}, 'Edge visibility scopes. Toggle edges that are inside/boundary/outside cycle.'),
                    h('div', {class: 'edge-scopes'}, scopes.map((scope) => 
                        h('label', {}, [
                            h('input', {
                                type: 'checkbox',
                                name: 'scope',
                                value: scope,
                            }, [], {
                                change: (event) => handlers.selectScope(event.target),
                            }, (e) => {
                                e.checked = defaultSelected.has(scope);
                            }),
                            scope,
                        ]),
                    )),
                    h('button', {}, 'Focus zoom', {
                        click: (event) => {
                            handlers.zoom()
                        }
                    }),
                ])
            },
            removeScopes(elementId) {
                r(`${elementId} .menu-scope`, [])
            },
            listRefactorings(refactorings, handlers, cycleIndex = null) {
                if (refactorings === null) {
                    r('#menu-refactor', [
                        h('h2', {}, ['Refactoring Opportunities']),
                        h('p', {}, 'No cycle selected. Select a cycle to generate refactoring opportunities.')
                    ])
                    return;
                }
                if (refactorings.length === 0) {
                    r('#menu-refactor', [
                        h('h2', {}, ['Refactoring Opportunities']),
                        h('p', {}, 'No refactoring opportunities have been found' + (cycleIndex === null ? '.' : ` for cycle ${cycleIndex+1}.`))
                    ])
                    return;
                }
                const isRankedRefactoring = refactorings.length > 0 && Object.hasOwn(refactorings[0], 'score')
                r('#menu-refactor', [
                    h('h2', {}, ['Refactoring Opportunities']),
                    h('ul', {}, refactorings.map((refactoring, idx) => {
                        const refactoringSuggestion = isRankedRefactoring ? refactoring.suggestion : refactoring
                        const scoreElement = isRankedRefactoring ? [h('span', { class: 'refactoring-score' }, `${refactoring.score}/100`)] : []

                        return h('li', { class: 'selectable-list-item' }, [
                            h('div', { class: 'refactoring-header' }, [
                                h('h3', {}, `Option ${idx + 1}`), ...scoreElement
                            ]),
                            h('p', {}, `${refactoringSuggestion.description}`),
                            h('button', {}, 'preview', {
                                click: (event) => {
                                    const item = event.currentTarget.closest('li');
                                    item.parentElement.querySelectorAll('#menu-refactor .selectable-list-item.active').forEach((el) => el.classList.remove('active'));
                                    item.classList.add('active');
                                    handlers.preview(refactoringSuggestion);
                                },
                            }),
                            h('button', {}, 'accept', {
                                click: (event) => {
                                    const item = event.currentTarget.closest('li');
                                    item.parentElement.querySelectorAll('#menu-refactor .selectable-list-item.active').forEach((el) => el.classList.remove('active'));
                                    item.classList.add('active');
                                    handlers.accept(refactoringSuggestion);
                                },
                            })
                        ]);
                    })),
                ]);
            },
            renderCycleDescription(description) {
                this.renderDescription(description, '#cycle-description', "Cycle description")
            },
            renderRefactorDescription(description) {
                this.renderDescription(description, '#refactoring-description', 'Refactoring description')
            },
            renderDescription(description, elementId, title) {
                let isOpen = true;

                let content;
                if (typeof description === 'string') {
                    content = h('div', {class: 'description-content open'}, [
                        h('h2', {}, title),
                        ...description.split("\n").map((d) => h('p', {}, d))
                    ]);
                } else {
                    content = h('div', {class: 'description-content open'}, [
                        h('h2', {}, title),
                        description.render()
                    ]);
                }

                const button = h('button', 
                    {
                        class: 'description-toggle',
                        'aria-expanded': 'false',
                        title: 'Toggle refactoring description'
                    }, 
                    downSvg, 
                    {
                        click: () => {
                            isOpen = !isOpen;

                            content.classList.toggle('open', isOpen);
                            button.innerHTML = isOpen ? upSvg : downSvg;
                            button.setAttribute(
                                'aria-expanded',
                                String(isOpen)
                            );
                        }
                    }
                );
                button.innerHTML = downSvg;

                r(elementId, [
                    h('div', { class: 'description-header' }, [
                        button
                    ]),
                    content
                ]);
            }
        }
	}
