import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { api } from "../api/client";
import type { PublicPrivacyInfo } from "../api/types";
import { Logo } from "../components/Logo";
import { ThemeToggle } from "../components/ThemeToggle";

/**
 * Aviso de privacidade (público, sem login): o que o restaurante faz com dados pessoais.
 * O contato vem de GET /public/privacy (configurado pela gestão na tela Privacidade).
 */
export function PrivacyNoticePage() {
  const [info, setInfo] = useState<PublicPrivacyInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<PublicPrivacyInfo>("/public/privacy")
      .then(setInfo)
      .catch(() => setFailed(true));
  }, []);

  const years = info ? Math.round(info.customerRetentionDays / 365) : 1;
  const period = years === 1 ? "1 ano" : `${years} anos`;
  const contact = info?.contact ? (
    <>
      pelo contato <strong className="privacy-notice__contact">{info.contact}</strong> ou com a gerência no restaurante
    </>
  ) : (
    <>fale com a gerência no restaurante</>
  );

  return (
    <div className="public">
      <header className="topbar public__bar">
        <Link to="/" className="public__home" aria-label="Massa de Forno — cardápio">
          <Logo />
        </Link>
        <div className="topbar__actions">
          <ThemeToggle />
        </div>
      </header>
      <main className="content public__content">
        <article className="card privacy-notice">
          <h1>
            <ShieldCheck size={24} aria-hidden /> Aviso de privacidade
          </h1>
          <p className="muted">
            Como o restaurante Massa de Forno (o controlador dos dados) trata dados pessoais, conforme a Lei Geral de
            Proteção de Dados (Lei 13.709/2018).
          </p>

          <section>
            <h2>Cardápio e pedido pela mesa</h2>
            <p>
              Para ver o cardápio ou pedir pelo QR code da mesa você <strong>não precisa de cadastro nem de login</strong>.
              Se quiser, pode informar um nome para o garçom chamar você; ele fica no pedido e, para a próxima vez, neste
              aparelho (apague em <strong>Esquecer neste aparelho</strong>, no cardápio). O endereço IP da conexão é
              usado apenas para proteger o sistema contra abusos (limite de pedidos e de tentativas de login), fica só na
              memória do servidor por alguns minutos e não é guardado.
            </p>
          </section>

          <section>
            <h2>Pedido pelo site (delivery ou retirada)</h2>
            <p>
              Também <strong>sem cadastro nem login</strong>. Pedimos só nome e telefone (para confirmar e falar com você
              sobre o pedido) e, no delivery, o endereço e um complemento. Esses dados ficam só naquele pedido e são
              apagados automaticamente depois de <strong>90 dias</strong> do fim do pedido, ou depois de{" "}
              <strong>30 dias</strong> se ele for cancelado antes de ir para a cozinha (o pedido e o valor ficam, sem
              identificar você). Se ficar
              valor em aberto (fiado), guardamos só nome e telefone até a conta ser paga ou encerrada.
              Você recebe um link secreto para acompanhar o pedido; quem tiver o link vê a situação, os itens e os valores,
              nunca o seu nome, telefone ou endereço. O pagamento é feito na entrega ou na retirada: o site não pede dados
              de cartão.
            </p>
            <p>
              Neste aparelho ficam guardados o carrinho e os links dos seus pedidos dos últimos 2 dias. Seus dados de
              contato só ficam guardados se você marcar <strong>Lembrar meus dados neste aparelho</strong>; para apagar,
              desmarque essa opção ou toque em <strong>Esquecer neste aparelho</strong> no topo do cardápio.
            </p>
          </section>

          <section>
            <h2>Clientes de delivery e da fidelidade</h2>
            <p>Quando você pede um delivery pelo telefone ou no balcão, ou entra no programa de fidelidade, a equipe pode cadastrar:</p>
            <ul>
              <li>nome e telefone (para identificar e falar com você sobre o pedido);</li>
              <li>endereço e complemento (só para a entrega);</li>
              <li>e-mail e data de aniversário, se você quiser informar;</li>
              <li>histórico de compras e pontos da fidelidade.</li>
            </ul>
            <p>
              Não anotamos dados de saúde no cadastro: se você tem alguma alergia, avise na hora do pedido para ela ir na
              observação daquele pedido.
            </p>
          </section>

          <section>
            <h2>Para que usamos</h2>
            <ul>
              <li>
                <strong>Entregar o pedido</strong> e cobrar por ele (execução do pedido que você fez);
              </li>
              <li>
                <strong>Guardar vendas e pagamentos</strong> pelo tempo que a lei fiscal e contábil exige (obrigação
                legal);
              </li>
              <li>
                <strong>Fidelidade e contato de marketing</strong> só com a sua autorização, que você pode retirar quando
                quiser. Sem ela, você não ganha pontos, e nenhum contato de marketing é feito.
              </li>
            </ul>
            <p>Os dados não são vendidos. Dentro do restaurante, cada pessoa da equipe vê só o que o trabalho dela exige.</p>
          </section>

          <section>
            <h2>Por quanto tempo</h2>
            <p>
              Se você ficar <strong>{period} sem comprar nem abrir conta em mesa</strong>, o seu cadastro é anonimizado automaticamente: nome,
              telefone, endereço e os demais dados de contato são apagados e os pontos da fidelidade saem. As vendas ficam
              registradas sem identificar você, porque a lei manda guardar os registros financeiros.
            </p>
          </section>

          <section>
            <h2>Seus direitos</h2>
            <p>
              Você pode pedir para saber quais dados temos sobre você e receber uma cópia, corrigir o que estiver errado,
              retirar a autorização da fidelidade ou do marketing e pedir a eliminação (anonimização) do seu cadastro. Para
              isso, {contact}.
            </p>
            {failed && <p className="muted small">Não foi possível carregar o contato agora; fale com a gerência no restaurante.</p>}
          </section>

          <p>
            <Link to="/" className="btn btn--small btn--ghost">
              <ArrowLeft size={16} aria-hidden /> Voltar ao cardápio
            </Link>
          </p>
        </article>
      </main>
    </div>
  );
}

/**
 * Link discreto para o aviso (rodapé do cardápio, da mesa e do login). `newTab` na mesa: abre
 * em outra aba para o cliente não perder o pedido que está montando.
 */
export function PrivacyLink({ className = "", newTab = false }: { className?: string; newTab?: boolean }) {
  return (
    <p className={`privacy-link ${className}`}>
      <Link to="/privacidade" {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
        Privacidade e seus dados
      </Link>
    </p>
  );
}
