import { CookingPot } from "lucide-react";

export function Logo({ large = false }: { large?: boolean }) {
  return (
    <span className={`logo ${large ? "logo--large" : ""}`}>
      <span className="logo__mark" aria-hidden>
        <CookingPot size={large ? 26 : 18} />
      </span>
      <span className="logo__text">Massa de Forno</span>
    </span>
  );
}
