import { FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loginCheckout, request } from "@/lib/api";

type Alert = {
  id: string;
  reference: string;
  partIndex: number;
  partCount: number;
  content: string;
  alertedAt: string;
  user: { name: string | null; phone: string; phoneE164: string | null };
};
const path = "/admin/coach/workout-delivery-alerts";

export default function WorkoutAlerts() {
  const [token, setToken] = useState("");
  const [rows, setRows] = useState<Alert[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Falha ao consultar entregas.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function load(key: string) {
    setRows(await request<Alert[]>(path, { method: "GET" }, key));
  }
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const { tokens } = await loginCheckout(
        String(data.get("email")),
        String(data.get("password")),
      );
      await load(tokens.accessToken);
      setToken(tokens.accessToken);
    });
  }
  function resolve(row: Alert, missing: boolean) {
    if (
      !window.confirm(
        missing
          ? "Você verificou a conversa na conta do agente e confirmou que esta parte está ausente? Uma mensagem atrasada ainda pode chegar."
          : "Você encontrou esta parte com a mesma referência na conversa do agente?",
      )
    )
      return;
    void run(async () => {
      const action = missing ? "requeue-missing" : "confirm-observed";
      const result = await request<{ alreadyAccepted?: boolean }>(
        path + "/" + row.id + "/" + action,
        { method: "POST", body: { reference: row.reference } },
        token,
      );
      await load(token);
      setNotice(
        missing && !result.alreadyAccepted
          ? "Parte recolocada na fila. As seguintes aguardam a entrega."
          : "Entrega confirmada. A fila pode continuar.",
      );
    });
  }
  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6">
      <h1 className="text-2xl font-bold">Entregas de treinos pendentes</h1>
      {notice && <p role="status">{notice}</p>}
      {!token ? (
        <form onSubmit={login} className="max-w-sm space-y-4">
          <label>
            E-mail administrativo
            <Input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Senha
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          <Button disabled={busy}>Entrar</Button>
        </form>
      ) : (
        <>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => void run(() => load(token))}>
              Atualizar
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setToken("");
                setRows([]);
                setNotice("");
              }}
            >
              Sair
            </Button>
          </div>
          {!rows.length && <p>Nenhuma entrega pendente de conferência.</p>}
          {rows.map((row) => (
            <article key={row.id} className="space-y-3 rounded-lg border p-4">
              <h2 className="font-semibold">
                {row.user.name} · Parte {row.partIndex + 1} de {row.partCount}
              </h2>
              <p>
                {new Date(row.alertedAt).toLocaleString("pt-BR")} ·{" "}
                {row.user.phoneE164 ?? row.user.phone}
              </p>
              <p className="whitespace-pre-wrap">{row.content}</p>
              <p>Ref. {row.reference}</p>
              <a
                className="underline"
                href={
                  "https://wa.me/" +
                  (row.user.phoneE164 ?? row.user.phone).replace(/\D/g, "")
                }
                target="_blank"
                rel="noreferrer"
              >
                Abrir conversa no WhatsApp da conta do agente
              </a>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => resolve(row, false)}>
                  Encontrei a parte · continuar
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => resolve(row, true)}
                >
                  Conferi a ausência · reenviar esta parte
                </Button>
              </div>
            </article>
          ))}
        </>
      )}
    </main>
  );
}
