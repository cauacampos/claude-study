import { CupSoda, IceCreamCone, Package, Salad, Soup, UtensilsCrossed, type LucideIcon } from "lucide-react";

/** Ícone no lugar da foto do prato, pela categoria (PDV e cardápio público). */
export function categoryIcon(category: string, kind: "simples" | "combo"): LucideIcon {
  const c = category.toLowerCase();
  if (kind === "combo" || c.includes("combo")) return Package;
  if (c.includes("bebida") || c.includes("suco") || c.includes("drink")) return CupSoda;
  if (c.includes("sobremesa") || c.includes("doce")) return IceCreamCone;
  if (c.includes("salada") || c.includes("entrada")) return Salad;
  if (c.includes("massa") || c.includes("lasanha") || c.includes("prato")) return Soup;
  return UtensilsCrossed;
}

/** "massas" -> "Massas". */
export const categoryLabel = (category: string) => category.charAt(0).toUpperCase() + category.slice(1);
