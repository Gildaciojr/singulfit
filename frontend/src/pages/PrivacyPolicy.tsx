// src/pages/PrivacyPolicy.tsx
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { landingData } from "@/data/default-landing";

export default function PrivacyPolicy() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Header data={landingData.header} />

      <main className="container mx-auto px-6 py-20 max-w-4xl">
        {/* TÍTULO */}
        <header className="text-center mb-16">
          <h1 className="text-4xl md:text-5xl font-bold tracking-tight">
            🥗 Política de Privacidade – SingulFit
          </h1>
          <p className="text-muted-foreground mt-4">
            Última atualização: 24 de outubro de 2026
          </p>
        </header>

        {/* CONTEÚDO */}
        <section className="space-y-12 text-lg leading-relaxed text-foreground/90">
          <p>
            A <strong>SingulFit</strong> respeita sua privacidade e se
            compromete a proteger todos os dados fornecidos pelos usuários. Esta
            Política de Privacidade explica como coletamos, utilizamos,
            armazenamos e tratamos as informações quando você utiliza nossos
            serviços via WhatsApp, site ou checkout web. O responsável pelo
            serviço é Blackstore, CNPJ 52.820.702/0001-15. O canal para
            privacidade e atendimento é atendimento@singulfit.com.br.
          </p>

          {/* 1. INFORMAÇÕES COLETADAS */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              1. Informações que Coletamos
            </h2>

            <h3 className="text-xl font-semibold mb-2">
              a) Dados fornecidos pelo usuário
            </h3>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                Nome, e-mail, número do WhatsApp e dados cadastrais e de
                cobrança informados no checkout;
              </li>
              <li>Mensagens enviadas (texto, áudio e imagem);</li>
              <li>Fotos de refeições e atividades físicas;</li>
              <li>
                Informações corporais, objetivos, alimentação, experiência de
                treino, disponibilidade e equipamentos;
              </li>
              <li>
                Dados de saúde que você informar, como alergias, restrições,
                condições médicas e lesões, usados para personalizar o
                acompanhamento.
              </li>
            </ul>

            <h3 className="text-xl font-semibold mt-6 mb-2">
              b) Dados coletados automaticamente
            </h3>
            <ul className="list-disc pl-6 space-y-2">
              <li>Data e hora das interações;</li>
              <li>Identificador único do usuário;</li>
              <li>Dados de uso do site e do checkout;</li>
              <li>Status da assinatura e plano contratado.</li>
            </ul>
          </article>

          {/* 2. USO DOS DADOS */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              2. Como Utilizamos os Dados
            </h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>Analisar refeições e treinos com IA;</li>
              <li>Gerar relatórios e dados nutricionais;</li>
              <li>Registrar histórico alimentar e físico;</li>
              <li>Oferecer recomendações personalizadas;</li>
              <li>
                Executar a contratação, verificar pagamentos, administrar acesso
                e cotas, atender solicitações e investigar falhas.
              </li>
            </ul>
            <p className="mt-4">
              O cadastro e a prestação do serviço envolvem dados necessários à
              contratação e ao atendimento de obrigações legais. A
              personalização com dados de saúde depende da autorização
              específica solicitada no cadastro. Essa autorização é separada da
              ciência dos documentos e não autoriza publicidade. Informe apenas
              dados pertinentes ao seu acompanhamento, evitando informações
              pessoais de terceiros.
            </p>
          </article>

          {/* 3. COMPARTILHAMENTO */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              3. Compartilhamento de Dados
            </h2>
            <p>
              O funcionamento do serviço envolve prestadores que processam dados
              necessários às suas funções. Isso inclui:
            </p>
            <ul className="list-disc pl-6 space-y-2 mt-2">
              <li>Cumprir obrigações legais;</li>
              <li>Garantir segurança da plataforma;</li>
              <li>Processamento de pagamento via PagBank.</li>
              <li>
                Processamento de mensagens, imagens e áudio por serviços de
                inteligência artificial, incluindo OpenAI, para produzir as
                respostas solicitadas;
              </li>
              <li>
                WhatsApp e a integração Evolution para receber e enviar
                mensagens;
              </li>
              <li>
                Prestadores de hospedagem e infraestrutura necessários à
                operação.
              </li>
            </ul>
            <p className="mt-4">
              Esses serviços podem envolver processamento fora do Brasil. O
              tratamento e as transferências devem observar as regras aplicáveis
              à proteção de dados e os contratos com os prestadores. Dados não
              são vendidos pelo serviço.
            </p>
          </article>

          {/* 4. ARMAZENAMENTO */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              4. Armazenamento e Segurança
            </h2>
            <p>
              O sistema utiliza autenticação e controle de acesso. O histórico
              cadastral, conversacional e de acompanhamento é mantido para
              operar o serviço e atender suas solicitações. Dados são
              conservados pelo tempo necessário às finalidades informadas e às
              obrigações legais; o encerramento da conta não elimina registros
              cuja conservação seja necessária, como documentos de cobrança.
              Solicite ao atendimento informações sobre conservação e exclusão.
            </p>
          </article>

          {/* 5. CONTROLE DO USUÁRIO */}
          <article>
            <h2 className="text-2xl font-bold mb-4">5. Seus Direitos</h2>
            <p>Você pode solicitar:</p>
            <ul className="list-disc pl-6 space-y-2 mt-2">
              <li>Acesso aos seus dados;</li>
              <li>Correção ou exclusão;</li>
              <li>Encerramento da conta.</li>
              <li>
                Informações sobre o uso e o compartilhamento de dados, revisão
                de decisões automatizadas e revogação da autorização para dados
                de saúde.
              </li>
            </ul>
            <p className="mt-4">
              A revogação pode impedir a personalização que depende desses
              dados. O atendimento pode solicitar informações para verificar sua
              identidade antes de atender ao pedido. Os registros de autorização
              do cadastro identificam a conta, a data, a finalidade e a versão
              dos documentos; não incluem o conteúdo dos seus dados de saúde.
            </p>
            <p className="mt-4">
              Contato:{" "}
              <a
                href="mailto:atendimento@singulfit.com.br"
                className="text-primary underline"
              >
                atendimento@singulfit.com.br
              </a>
            </p>
          </article>

          {/* 6. WHATSAPP */}
          <article>
            <h2 className="text-2xl font-bold mb-4">6. Uso do WhatsApp</h2>
            <p>
              As mensagens passam pelo WhatsApp, pela integração de mensageria e
              pelos serviços usados para responder à sua solicitação. As
              informações do perfil e o histórico da conta ajudam a
              contextualizar o acompanhamento. Respostas automatizadas podem ser
              questionadas pelo canal de atendimento.
            </p>
          </article>

          {/* 7. PAGAMENTOS */}
          <article>
            <h2 className="text-2xl font-bold mb-4">7. Pagamentos e PagBank</h2>
            <p>
              O PagBank processa os pagamentos. A SingulFit conserva os
              registros necessários à cobrança e ao acesso, incluindo faturas,
              valores, status, referências do pagamento e, quando
              disponibilizados, bandeira e últimos quatro dígitos do cartão. O
              número completo do cartão e o código de segurança não fazem parte
              desses registros.
            </p>
          </article>

          {/* 8. ATUALIZAÇÕES */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              8. Alterações nesta Política
            </h2>
            <p>
              Atualizações poderão ocorrer. Mudanças relevantes serão
              comunicadas via site ou WhatsApp.
            </p>
          </article>
        </section>
      </main>

      <Footer />
    </div>
  );
}
