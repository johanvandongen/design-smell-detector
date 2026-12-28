/** How a column's values are stored and shown. */
export type ColumnType =
    | 'text'
    | 'count'
    | 'duration' /** Milliseconds; shown as '1m 05s', written to CSV in seconds. */
    | 'percent'; /** A fraction from 0 to 1; shown as '42%', written to CSV as 0-100. */

export interface Column {
    header: string;
    type: ColumnType;
}

export type Cell = string | number | null;

/** The result of a metric. It holds raw values, so it can be shown in the tool, the console or a CSV file. */
export interface Table {
    name: string; /** Identifies the metric, for example in `--metric` and the CSV file name. */
    title: string;
    description?: string;
    columns: Column[];
    rows: Cell[][];
}

/** Formats a table for reading (the tool, the console) and for CSV. */
export class TableFormat {
    static duration(milliseconds: number): string {
        const totalSeconds = Math.round(milliseconds / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = String(totalSeconds % 60).padStart(2, '0');
        return `${minutes}m ${seconds}s`;
    }

    /** The value as it is shown to a reader. */
    static cell(column: Column, value: Cell): string {
        if (value === null) {
            return '-';
        }
        switch (column.type) {
            case 'duration':
                return TableFormat.duration(Number(value));
            case 'percent':
                return `${Math.round(Number(value) * 100)}%`;
            default:
                return String(value);
        }
    }

    /** One object per row, with formatted values: the input of `console.table`. */
    static toRecords(table: Table): Record<string, string>[] {
        return table.rows.map((row) =>
            Object.fromEntries(table.columns.map((column, i) => [column.header, TableFormat.cell(column, row[i])])));
    }

    static toCsv(table: Table): string {
        const header = table.columns.map((column) => TableFormat.escapeCsv(TableFormat.csvHeader(column)));
        const rows = table.rows.map((row) => table.columns.map((column, i) => TableFormat.escapeCsv(TableFormat.csvValue(column, row[i]))));
        return [header, ...rows].map((cells) => cells.join(',')).join('\n') + '\n';
    }

    private static csvHeader(column: Column): string {
        return column.type === 'duration' ? `${column.header} (s)` : column.header;
    }

    private static csvValue(column: Column, value: Cell): string {
        if (value === null) {
            return '';
        }
        switch (column.type) {
            case 'duration':
                return (Number(value) / 1000).toFixed(1);
            case 'percent':
                return (Number(value) * 100).toFixed(1);
            default:
                return String(value);
        }
    }

    private static escapeCsv(text: string): string {
        return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }
}
