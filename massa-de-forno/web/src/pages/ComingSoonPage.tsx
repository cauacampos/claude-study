import { Hammer } from "lucide-react";

export function ComingSoonPage({ title }: { title: string }) {
  return (
    <section className="card empty-page">
      <Hammer size={32} aria-hidden />
      <h1>{title}</h1>
      <p>Esta tela ainda vai ser feita.</p>
    </section>
  );
}
