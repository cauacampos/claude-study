import { Minus, Plus } from "lucide-react";

/** Botões − quantidade + (como no layout do PDV). */
export function Stepper(props: {
  value: number;
  onChange: (n: number) => void;
  label: string;
  min?: number;
  canAdd?: boolean;
  small?: boolean;
}) {
  const min = props.min ?? 0;
  return (
    <span className={`stepper ${props.small ? "stepper--small" : ""}`}>
      <button
        type="button"
        className="stepper__btn"
        onClick={() => props.onChange(props.value - 1)}
        disabled={props.value <= min}
        aria-label={`Diminuir ${props.label}`}
      >
        <Minus size={14} />
      </button>
      <span className="stepper__value" aria-live="polite" aria-label={`${props.label}: ${props.value}`}>
        {props.value}
      </span>
      <button
        type="button"
        className="stepper__btn stepper__btn--add"
        onClick={() => props.onChange(props.value + 1)}
        disabled={props.canAdd === false}
        aria-label={`Aumentar ${props.label}`}
      >
        <Plus size={14} />
      </button>
    </span>
  );
}
