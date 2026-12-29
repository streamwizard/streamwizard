import { InputGroup, InputGroupAddon, InputGroupInput, Label } from "@repo/ui";
import { FieldError } from "@/components/shared/commands/field-error";

type NumberFieldProps = { id: string; label: string; unit: string; help: string; value: string; min: number; max: number; error: string | undefined; onChange(value: string): void };

/** A whole number, with its unit behind it. `value` is what is typed. */
export function NumberField({ id, label, unit, help, value, min, max, error, onChange }: NumberFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <InputGroup className="h-11 md:h-9">
        <InputGroupInput
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          aria-invalid={error !== undefined}
          aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
          onChange={({ target }) => onChange(target.value)}
        />
        <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
      </InputGroup>
      <p id={`${id}-help`} className="text-muted-foreground text-xs">
        {help}
      </p>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}
