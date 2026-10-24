// src/pages/Terms.tsx
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { landingData } from "@/data/default-landing";

export default function Terms() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Header data={landingData.header} />

      <main className="container mx-auto px-6 py-20 max-w-4xl">
        <header className="text-center mb-16">
          <h1 className="text-4xl md:text-5xl font-bold tracking-tight">
            ⚖️ Termos de Uso – SingulFit
          </h1>
          <p className="text-muted-foreground mt-4">
            Última atualização: 24 de outubro de 2026
          </p>
        </header>

        <section className="space-y-12 text-lg leading-relaxed text-foreground/90">
          {/* 1 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">1. Introdução</h2>
            <p>
              Estes termos descrevem o serviço SingulFit, oferecido por
              Blackstore, CNPJ 52.820.702/0001-15, no WhatsApp, no site e no
              checkout. Leia os documentos antes de contratar. No cadastro, a
              ciência dos termos e a autorização específica para tratar os dados
              de saúde usados na personalização são solicitadas separadamente.
            </p>
          </article>

          {/* 2 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">2. Definições</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                <strong>SingulFit:</strong> Assistente de inteligência
                artificial para alimentação, treinos e bem-estar.
              </li>
              <li>
                <strong>Usuário:</strong> Qualquer pessoa que utiliza nossos
                serviços.
              </li>
              <li>
                <strong>Serviços:</strong> Registro alimentar, acompanhamento e
                elaboração de sugestões de alimentação e treino, conforme o
                plano contratado e os dados fornecidos.
              </li>
              <li>
                <strong>Conta:</strong> Perfil vinculado ao número do WhatsApp.
              </li>
            </ul>
          </article>

          {/* 3 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">3. Cadastro e Acesso</h2>
            <p>Para utilizar o serviço, o usuário deve:</p>
            <ul className="list-disc pl-6 space-y-2 mt-2">
              <li>Fornecer um número válido de WhatsApp;</li>
              <li>Ser maior de 18 anos;</li>
              <li>Oferecer dados verídicos ao interagir com a IA.</li>
            </ul>
          </article>

          {/* 4 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">4. Funcionalidades</h2>
            <p>A SingulFit oferece recursos como:</p>
            <ul className="list-disc pl-6 space-y-2 mt-2">
              <li>Análise nutricional de refeições;</li>
              <li>Recomendações automáticas;</li>
              <li>Ativação e atendimento pelo WhatsApp cadastrado;</li>
              <li>Gestão do status de assinatura pelo checkout;</li>
              <li>
                Planos de treino para academia, CrossFit, casa, corrida e
                caminhada, conforme perfil, limitações, equipamentos e
                disponibilidade;
              </li>
            </ul>
          </article>

          {/* 5 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">5. Planos e Assinaturas</h2>
            <p>
              O preço, os recursos e os limites de uso são apresentados na
              oferta e no checkout. Os pagamentos são processados pelo PagBank.
              A renovação é manual e respeita os ciclos da assinatura; gerar um
              PIX não efetua débito automático. Confira as datas do ciclo e o
              status do pagamento no checkout. O acesso depende da confirmação
              do pagamento e de um ciclo válido.
            </p>
            <p className="mt-4">
              Para dúvidas, cancelamento ou reembolso, escreva para{" "}
              <a
                href="mailto:atendimento@singulfit.com.br"
                className="text-primary underline"
              >
                atendimento@singulfit.com.br
              </a>
              . A contratação pela internet preserva o direito de arrependimento
              no prazo legal de sete dias, observadas as regras aplicáveis. O
              pedido deve identificar a conta e a contratação para permitir sua
              localização. O atendimento confirma o recebimento e informa o
              andamento; cancelar a continuidade do serviço e solicitar a
              devolução de uma cobrança são solicitações distintas.
            </p>
          </article>

          {/* 6 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              6. Direitos e Obrigações
            </h2>

            <h3 className="text-xl font-semibold mb-2 mt-4">Usuário</h3>
            <ul className="list-disc pl-6 space-y-2">
              <li>Usar a plataforma de forma ética;</li>
              <li>Manter seus dados atualizados;</li>
              <li>Proteger seu dispositivo de acessos indevidos.</li>
            </ul>

            <h3 className="text-xl font-semibold mb-2 mt-6">SingulFit</h3>
            <ul className="list-disc pl-6 space-y-2">
              <li>Proteger dados e comunicações;</li>
              <li>
                Manter e acompanhar o funcionamento do serviço e tratar falhas
                comunicadas;
              </li>
              <li>Oferecer suporte quando necessário.</li>
            </ul>
          </article>

          {/* 7 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              7. Limitações de Responsabilidade
            </h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                Instabilidades causadas por terceiros (WhatsApp, operadoras);
              </li>
              <li>Interpretações incorretas por informações incompletas;</li>
              <li>
                Acompanhamento físico não substitui profissionais de saúde.
              </li>
              <li>
                As respostas são produzidas com inteligência artificial e podem
                conter erros. As estimativas alimentares dependem da qualidade
                das informações fornecidas.
              </li>
              <li>
                Informe condições de saúde, lesões e restrições relevantes.
                Busque orientação profissional para adequar exercícios à sua
                condição; interrompa o exercício diante de sintomas e procure
                atendimento quando necessário.
              </li>
              <li>
                O serviço não oferece diagnóstico, tratamento médico nem
                atendimento de emergência.
              </li>
            </ul>
          </article>

          {/* 8 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">
              8. Atualizações dos Termos
            </h2>
            <p>
              Os termos podem ser atualizados. Alterações relevantes serão
              informadas nos canais do serviço; quando necessário, uma nova
              manifestação será solicitada. A autorização para dados de saúde
              não inclui publicidade e pode ser revogada pelo atendimento.
            </p>
          </article>

          {/* 9 */}
          <article>
            <h2 className="text-2xl font-bold mb-4">9. Foro</h2>
            <p>
              A resolução de conflitos observará os direitos do consumidor,
              inclusive as regras aplicáveis ao seu domicílio. Para as demais
              situações, fica indicado o foro da Comarca de Uruana – GO.
            </p>
          </article>
        </section>
      </main>

      <Footer />
    </div>
  );
}
