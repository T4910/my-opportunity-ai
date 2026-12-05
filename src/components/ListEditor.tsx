/**
 * Edits an array of flat records (education, tests, experience…). Each field
 * is a text, number or select input; numbers accept empty for null.
 */
import { Input } from "#/components/ui/input";

export type FieldSpec<T> = {
  key: keyof T & string;
  label: string;
  type?: "text" | "number" | "textarea";
  options?: ReadonlyArray<string>;
  wide?: boolean;
};

export function ListEditor<T extends Record<string, unknown>>({
  items,
  fields,
  empty,
  onChange,
  addLabel,
}: {
  items: ReadonlyArray<T>;
  fields: ReadonlyArray<FieldSpec<T>>;
  empty: T;
  onChange: (items: Array<T>) => void;
  addLabel: string;
}) {
  const update = (index: number, key: keyof T, value: unknown) =>
    onChange(items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));

  return (
    <div className="space-y-3">
      {items.map((item, index) => (
        // Index keys are fine here: rows are only appended or removed explicitly.
        <div key={index} className="grid gap-2 rounded-sm border p-3 sm:grid-cols-2">
          {fields.map((field) => {
            const value = item[field.key];
            const id = `${field.key}-${index}`;
            return (
              <label
                key={field.key}
                htmlFor={id}
                className={field.wide || field.type === "textarea" ? "sm:col-span-2" : ""}
              >
                <span className="label-caps">{field.label}</span>
                {field.options ? (
                  <select
                    id={id}
                    className="mt-1 h-9 w-full rounded-sm border bg-background px-2 text-sm"
                    value={String(value ?? "")}
                    onChange={(e) => update(index, field.key, e.target.value)}
                  >
                    {field.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : field.type === "textarea" ? (
                  <textarea
                    id={id}
                    className="mt-1 min-h-16 w-full rounded-sm border bg-background px-2 py-1.5 text-sm"
                    value={String(value ?? "")}
                    onChange={(e) => update(index, field.key, e.target.value)}
                  />
                ) : (
                  <Input
                    id={id}
                    className="mt-1"
                    type={field.type === "number" ? "number" : "text"}
                    step="any"
                    value={value === null || value === undefined ? "" : String(value)}
                    onChange={(e) =>
                      update(
                        index,
                        field.key,
                        field.type === "number"
                          ? e.target.value === ""
                            ? null
                            : Number(e.target.value)
                          : e.target.value,
                      )
                    }
                  />
                )}
              </label>
            );
          })}
          <button
            type="button"
            className="meta justify-self-start hover:text-bad"
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            remove
          </button>
        </div>
      ))}
      <button type="button" className="meta hover:text-foreground" onClick={() => onChange([...items, { ...empty }])}>
        + {addLabel}
      </button>
    </div>
  );
}
