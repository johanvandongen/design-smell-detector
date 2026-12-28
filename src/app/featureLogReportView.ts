import { Table, TableFormat } from '../feature-logging/table';

/** Shows the tables of feature-log metrics in the report dialog. */
export class FeatureLogReportView {
    static render(container: HTMLElement, tables: readonly Table[]) {
        container.replaceChildren(...tables.flatMap((table) => FeatureLogReportView.renderTable(table)));
    }

    private static renderTable(table: Table): HTMLElement[] {
        const elements: HTMLElement[] = [FeatureLogReportView.element('h3', table.title)];
        if (table.description) {
            elements.push(FeatureLogReportView.element('p', table.description));
        }
        if (table.rows.length === 0) {
            elements.push(FeatureLogReportView.element('p', 'No data.'));
            return elements;
        }

        const headerRow = FeatureLogReportView.element('tr');
        headerRow.append(...table.columns.map((column) => FeatureLogReportView.element('th', column.header)));
        const bodyRows = table.rows.map((row) => {
            const tr = FeatureLogReportView.element('tr');
            tr.append(...table.columns.map((column, i) => FeatureLogReportView.element('td', TableFormat.cell(column, row[i]))));
            return tr;
        });

        const tableElement = FeatureLogReportView.element('table');
        tableElement.className = 'feature-log-report';
        const thead = FeatureLogReportView.element('thead');
        thead.append(headerRow);
        const tbody = FeatureLogReportView.element('tbody');
        tbody.append(...bodyRows);
        tableElement.append(thead, tbody);
        elements.push(tableElement);
        return elements;
    }

    private static element(tag: string, text?: string): HTMLElement {
        const element = document.createElement(tag);
        if (text !== undefined) {
            element.textContent = text;
        }
        return element;
    }
}
