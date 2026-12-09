import { SplitColumns } from "./split-columns";

export default {
  title: "component-library/SplitColumns",
};

const Column = ({ label, rows }: { label: string; rows: number }) => (
  <div className="space-y-2">
    <h3 className="text-sm font-medium">{label}</h3>
    <ul className="divide-y divide-border rounded-lg border border-border bg-card px-4">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="py-2 text-sm text-muted-foreground">
          Widget row {index + 1}
        </li>
      ))}
    </ul>
  </div>
);

/** Two columns with a handle between them. Hover the gap to see it, and drag to change the widths. */
export const Columns = () => (
  <div className="p-6">
    <SplitColumns left={<Column label="Needs you" rows={6} />} right={<Column label="Waiting" rows={3} />} />
  </div>
);
