import { useCommercialOffers } from "@/hooks/useCommercialOffers";
import { unavailableCommercialPlan } from "@/lib/commercial-offers";
import { FormEvent, ReactNode, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Copy,
  CreditCard,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/hooks/use-toast";
import {
  ApiError,
  AuthTokensResponse,
  CHECKOUT_STATUS_LABEL,
  CheckoutStatusResponse,
  createCreditCardPayment,
  createPixPayment,
  CreditCardPaymentResponse,
  CreateCreditCardPayload,
  getCreditCardPublicKey,
  getCheckoutStatus,
  PixPaymentResponse,
  registerCheckout,
  loginCheckout,
  resetCheckoutPassword,
  refreshCheckoutSession,
} from "@/lib/api";
import { encryptPagBankCard, loadPagBankSdk } from "@/lib/pagbank-sdk";
import {
  CommercialPlan,
  CommercialPlanType,
  checkoutPath,
  commercialPlanFromRouteParam,
  formatPlanPrice,
} from "@/lib/commercial-plans";
import {
  clearCheckoutSession,
  checkoutPixAttempt,
  resumeCheckoutPixAttempt,
  readCheckoutAccessToken,
  readCheckoutRefreshToken,
  saveCheckoutSession,
} from "@/lib/checkout-storage";
import { useCheckoutStatus } from "@/hooks/useCheckoutStatus";
import singulfitLogo from "@/assets/images/singulfit-logo.png";

type RegisterFormState = {
  firstName: string;
  lastName: string;
  phone: string;
  cpf: string;
  email: string;
  password: string;
};

type RegistrationConsentField = "termsAccepted" | "healthDataConsent";
type RegisterFormErrors = Partial<
  Record<keyof RegisterFormState | RegistrationConsentField, string>
>;

type PaymentMethodOption = "PIX" | "CREDIT_CARD";

type CardFormState = {
  holderName: string;
  holderCpf: string;
  cardNumber: string;
  expiry: string;
  cvv: string;
};

type CardFormErrors = Partial<Record<keyof CardFormState, string>>;

type CheckoutRouteParams = {
  planType?: string;
};

type PaymentDisplay = {
  qrCode: string | null;
  qrCodeImageUrl: string | null;
  expiresAt: string | null;
};

type CheckoutStatusPayment = NonNullable<CheckoutStatusResponse["payment"]>;
type SavedCheckoutSession = AuthTokensResponse;

const initialFormState: RegisterFormState = {
  firstName: "",
  lastName: "",
  phone: "",
  cpf: "",
  email: "",
  password: "",
};

const initialCardFormState: CardFormState = {
  holderName: "",
  holderCpf: "",
  cardNumber: "",
  expiry: "",
  cvv: "",
};

export default function Checkout() {
  const queryClient = useQueryClient();
  const [loginMode, setLoginMode] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [resetMode, setResetMode] = useState(false);
  const [resetPhone, setResetPhone] = useState("");
  const pixRequestInFlight = useRef(false);
  const params = useParams<CheckoutRouteParams>();
  const navigate = useNavigate();
  const initialPlan = commercialPlanFromRouteParam(params.planType);
  const [selectedPlan, setSelectedPlan] = useState<CommercialPlanType>(
    initialPlan.type,
  );
  const [form, setForm] = useState<RegisterFormState>(initialFormState);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [healthDataConsent, setHealthDataConsent] = useState(false);
  const [errors, setErrors] = useState<RegisterFormErrors>({});
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethodOption>("PIX");
  const [cardForm, setCardForm] = useState<CardFormState>(initialCardFormState);
  const [cardErrors, setCardErrors] = useState<CardFormErrors>({});
  const [savedCheckoutSession, setSavedCheckoutSession] =
    useState<SavedCheckoutSession | null>(() => readSavedCheckoutSession());
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [pixPayment, setPixPayment] = useState<PixPaymentResponse | null>(null);
  const [creditCardPayment, setCreditCardPayment] =
    useState<CreditCardPaymentResponse | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [securePaymentLoading, setSecurePaymentLoading] = useState(false);
  const [pollingStartedAt, setPollingStartedAt] = useState<number | null>(null);

  const offers = useCommercialOffers();
  const checkoutStatus = useCheckoutStatus({
    accessToken,
    refreshToken,
    onSessionExpired: expireCheckoutSession,
    onTokenRefresh: handleTokenRefresh,
    pollingStartedAt,
  });

  const offer = offers.data?.[selectedPlan];
  const contracted = checkoutStatus.data?.subscription;
  const plan: CommercialPlan = contracted
    ? {
        ...unavailableCommercialPlan(contracted.plan.type),
        name: contracted.plan.name,
        displayName: contracted.plan.name,
        price: Number(contracted.amount),
        description: "Condições da sua assinatura contratada.",
        features: [],
      }
    : (offer ?? unavailableCommercialPlan(selectedPlan));

  const registerMutation = useMutation({
    mutationFn: registerCheckout,
  });
  const pixMutation = useMutation({
    mutationFn: ({
      token,
      renewal = false,
    }: {
      token: string;
      renewal?: boolean;
    }) =>
      createPixPayment(
        {
          idempotencyKey: checkoutPixAttempt(),
          renewal,
        },
        token,
      ),
  });
  const creditCardMutation = useMutation({
    mutationFn: ({
      payload,
      token,
    }: {
      payload: CreateCreditCardPayload;
      token: string;
    }) => createCreditCardPayment(payload, token),
  });

  const currentStatus = checkoutStatus.data?.checkoutStatus;
  const currentPayment = pixPayment ?? checkoutStatus.data?.payment ?? null;
  const activePaymentMethod =
    checkoutStatus.data?.payment?.method === "CREDIT_CARD"
      ? "CREDIT_CARD"
      : paymentMethod;
  const submitting =
    registerMutation.isPending ||
    pixMutation.isPending ||
    creditCardMutation.isPending ||
    securePaymentLoading;

  function updateField(field: keyof RegisterFormState, value: string): void {
    setForm((current) => ({
      ...current,
      [field]: value,
    }));
    setErrors((current) => ({
      ...current,
      [field]: undefined,
    }));
  }

  function updateCardField(field: keyof CardFormState, value: string): void {
    setCardForm((current) => ({
      ...current,
      [field]: value,
    }));
    setCardErrors((current) => ({
      ...current,
      [field]: undefined,
    }));
  }

  function updateConsent(
    field: RegistrationConsentField,
    accepted: boolean,
  ): void {
    if (field === "termsAccepted") setTermsAccepted(accepted);
    else setHealthDataConsent(accepted);
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function selectPaymentMethod(nextMethod: PaymentMethodOption): void {
    setPaymentMethod(nextMethod);
    setCardErrors({});
  }

  function selectPlan(nextPlan: CommercialPlanType): void {
    setSelectedPlan(nextPlan);
    navigate(checkoutPath(nextPlan), { replace: true });
  }

  async function submitRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!offer) {
      toast({
        title: "Oferta indisponível",
        description: "Confira o catálogo antes de contratar.",
      });
      return;
    }
    const validation = validateForm(form, termsAccepted, healthDataConsent);
    const cardValidation =
      paymentMethod === "CREDIT_CARD" ? validateCardForm(cardForm) : {};

    if (
      Object.keys(validation).length > 0 ||
      Object.keys(cardValidation).length > 0
    ) {
      setErrors(validation);
      setCardErrors(cardValidation);
      return;
    }

    try {
      const registerResult = await registerMutation.mutateAsync({
        name: `${form.firstName.trim()} ${form.lastName.trim()}`,
        phone: form.phone,
        cpf: digitsOnly(form.cpf),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        planType: selectedPlan,
        offerPlanId: offer.id,
        termsAccepted,
        healthDataConsent,
      });

      clearCheckoutSession();
      saveCheckoutSession(registerResult.tokens, selectedPlan);
      setForm((current) => ({ ...current, password: "" }));
      setSavedCheckoutSession(registerResult.tokens);
      setAccessToken(registerResult.tokens.accessToken);
      setRefreshToken(registerResult.tokens.refreshToken);
      setSessionExpired(false);
      setPollingStartedAt(Date.now());

      if (paymentMethod === "PIX") {
        const pix = await pixMutation.mutateAsync({
          token: registerResult.tokens.accessToken,
        });
        setPixPayment(pix);
        toast({
          title: "PIX gerado",
          description: "Agora é só pagar e aguardar a ativação automática.",
        });
        return;
      }

      const cardPayment = await createCreditCardPaymentSecurely(
        registerResult.tokens.accessToken,
      );

      setCreditCardPayment(cardPayment);
      if (
        cardPayment.status === "REJECTED" ||
        cardPayment.status === "CANCELED"
      ) {
        toast({
          title: "Cartão recusado",
          description:
            "Não foi possível aprovar este pagamento. Confira os dados ou tente outro cartão.",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Pagamento enviado",
        description: "Estamos confirmando seu acesso automaticamente.",
      });
    } catch (error: unknown) {
      toast({
        title: "Não foi possível continuar",
        description: errorMessage(error),
        variant: "destructive",
      });
    }
  }

  async function retryPix(renewal = false) {
    if (pixRequestInFlight.current) return;
    if (!accessToken && !refreshToken) {
      expireCheckoutSession();
      return;
    }

    pixRequestInFlight.current = true;
    try {
      const previous = checkoutStatus.data?.payment;
      if (
        previous?.method === "PIX" &&
        previous.status === "CREATED" &&
        previous.idempotencyKey
      ) {
        resumeCheckoutPixAttempt(previous.idempotencyKey);
      }
      if (
        (currentStatus === "PAYMENT_EXPIRED" ||
          currentStatus === "PAYMENT_FAILED" ||
          renewal) &&
        previous?.status !== "CREATED"
      ) {
        checkoutPixAttempt(
          checkoutStatus.data?.payment?.id ??
            checkoutStatus.data?.invoice?.id ??
            "initial-payment",
        );
      }
      const { payment: pix, token } = await createPixWithSessionRefresh(
        renewal || contracted?.status !== "PENDING_PAYMENT",
      );

      setPixPayment(pix);
      setPollingStartedAt(Date.now());
      const status = await getCheckoutStatus(token);
      queryClient.setQueryData(["checkout-status", token], status);
    } catch (error: unknown) {
      toast({
        title: "Não foi possível gerar um novo PIX",
        description: errorMessage(error),
        variant: "destructive",
      });
    } finally {
      pixRequestInFlight.current = false;
    }
  }

  async function submitPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoggingIn(true);
    try {
      const result = await resetCheckoutPassword(
        form.email.trim().toLowerCase(),
        resetPhone,
        form.password,
      );
      clearCheckoutSession();
      setForm((current) => ({ ...current, password: "" }));
      setResetPhone("");
      setResetMode(false);
      setPixPayment(null);
      setCreditCardPayment(null);
      handleTokenRefresh(result.tokens);
      setPollingStartedAt(Date.now());
      toast({
        title: "Senha alterada",
        description: "Você já entrou na sua conta com a nova senha.",
      });
    } catch (error: unknown) {
      toast({
        title: "Não foi possível alterar a senha",
        description: errorMessage(error),
        variant: "destructive",
      });
    } finally {
      setLoggingIn(false);
    }
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoggingIn(true);
    try {
      const result = await loginCheckout(
        form.email.trim().toLowerCase(),
        form.password,
      );
      clearCheckoutSession();
      setForm((current) => ({ ...current, password: "" }));
      setPixPayment(null);
      setCreditCardPayment(null);
      handleTokenRefresh(result.tokens);
      setPollingStartedAt(Date.now());
    } catch (error: unknown) {
      toast({
        title: "Não foi possível entrar",
        description: errorMessage(error),
        variant: "destructive",
      });
    } finally {
      setLoggingIn(false);
    }
  }

  function handleTokenRefresh(tokens: AuthTokensResponse): void {
    saveCheckoutSession(tokens, selectedPlan);
    setSavedCheckoutSession(tokens);
    setAccessToken(tokens.accessToken);
    setRefreshToken(tokens.refreshToken);
    setSessionExpired(false);
  }

  function expireCheckoutSession(): void {
    clearCheckoutSession();
    setSavedCheckoutSession(null);
    setAccessToken(null);
    setRefreshToken(null);
    setPollingStartedAt(null);
    setSessionExpired(true);
  }

  function continueSavedCheckout(): void {
    if (!savedCheckoutSession) {
      return;
    }

    setAccessToken(savedCheckoutSession.accessToken);
    setRefreshToken(savedCheckoutSession.refreshToken);
    setSessionExpired(false);
    setPollingStartedAt(Date.now());
  }

  function startNewCheckout(): void {
    clearCheckoutSession();
    setSavedCheckoutSession(null);
    setAccessToken(null);
    setRefreshToken(null);
    setPixPayment(null);
    setCreditCardPayment(null);
    setPollingStartedAt(null);
    setSessionExpired(false);
    setTermsAccepted(false);
    setHealthDataConsent(false);
  }

  async function createPixWithSessionRefresh(
    renewal = false,
  ): Promise<{ payment: PixPaymentResponse; token: string }> {
    if (accessToken) {
      try {
        return {
          payment: await pixMutation.mutateAsync({
            token: accessToken,
            renewal,
          }),
          token: accessToken,
        };
      } catch (error: unknown) {
        if (!(error instanceof ApiError) || error.statusCode !== 401) {
          throw error;
        }
      }
    }

    if (!refreshToken) {
      expireCheckoutSession();
      throw new ApiError("Sessão de checkout expirada.", 401);
    }

    const refreshed = await refreshCheckoutSession(refreshToken);

    handleTokenRefresh(refreshed.tokens);

    const payment = await pixMutation.mutateAsync({
      token: refreshed.tokens.accessToken,
      renewal,
    });
    return { payment, token: refreshed.tokens.accessToken };
  }

  async function createCreditCardPaymentSecurely(
    token: string,
  ): Promise<CreditCardPaymentResponse> {
    const expiry = parseExpiry(cardForm.expiry);

    if (!expiry) {
      throw new ApiError("Informe uma validade válida para o cartão.", 400);
    }

    setSecurePaymentLoading(true);

    try {
      const [{ publicKey }, sdk] = await Promise.all([
        getCreditCardPublicKey(token),
        loadPagBankSdk(),
      ]);
      const encryptedCard = encryptPagBankCard(sdk, {
        publicKey,
        holderName: cardForm.holderName.trim(),
        cardNumber: digitsOnly(cardForm.cardNumber),
        expMonth: expiry.month,
        expYear: expiry.year,
        securityCode: digitsOnly(cardForm.cvv),
      });

      setCardForm((current) => ({
        ...current,
        cardNumber: "",
        expiry: "",
        cvv: "",
      }));

      return await creditCardMutation.mutateAsync({
        token,
        payload: {
          encryptedCard,
          holderName: cardForm.holderName.trim(),
          holderCpf: digitsOnly(cardForm.holderCpf),
          installments: 1,
          idempotencyKey: createIdempotencyKey("card"),
        },
      });
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        throw error;
      }

      if (error instanceof Error) {
        throw new ApiError(error.message, 400);
      }

      throw new ApiError(
        "Não foi possível carregar o ambiente seguro de pagamento.",
        400,
      );
    } finally {
      setSecurePaymentLoading(false);
    }
  }

  async function copyPixCode(code: string | null | undefined) {
    if (!code) {
      return;
    }

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard indisponível");
      }
      await navigator.clipboard.writeText(code);
      toast({
        title: "Código PIX copiado",
        description: "Cole no app do seu banco para concluir o pagamento.",
      });
    } catch {
      toast({
        title: "Copie o código PIX manualmente",
        description:
          "Selecione o código no campo Copia e cola e copie para o app do seu banco.",
        variant: "destructive",
      });
    }
  }

  return (
    <main className="relative isolate min-h-screen bg-[#f8f7f3] text-zinc-950">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(900px_520px_at_50%_0%,rgba(34,120,84,0.13),transparent_70%)]" />

      <div className="mx-auto w-full max-w-[1080px] px-4 py-4 sm:px-6 sm:py-5 lg:py-4">
        <Link
          to="/"
          className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-emerald-900 hover:text-emerald-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar ao início
        </Link>

        <section className="mt-3 grid min-w-0 gap-5 sm:gap-6 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] lg:items-start lg:gap-7">
          <PlanSummary
            plan={plan}
            availablePlans={contracted ? [] : Object.values(offers.data ?? {})}
            priceAvailable={Boolean(offer || contracted)}
            onSelectPlan={selectPlan}
          />

          {!accessToken && loginMode ? (
            <Card>
              <CardContent className="p-5">
                <h2 className="text-2xl font-bold">
                  {resetMode ? "Criar uma nova senha" : "Entre na sua conta"}
                </h2>
                <p className="mt-2 text-sm">
                  {resetMode
                    ? "Informe o e-mail e o WhatsApp da sua conta e escolha a nova senha."
                    : "Retome seu pagamento ou renove mantendo seu histórico."}
                </p>
                <form
                  onSubmit={resetMode ? submitPasswordReset : submitLogin}
                  className="mt-5 grid gap-3"
                >
                  <Label htmlFor="account-email">E-mail</Label>
                  <Input
                    id="account-email"
                    type="email"
                    autoComplete="username"
                    required
                    value={form.email}
                    onChange={(event) =>
                      updateField("email", event.target.value)
                    }
                  />
                  {resetMode ? (
                    <>
                      <Label htmlFor="account-phone">
                        WhatsApp cadastrado (com DDD)
                      </Label>
                      <Input
                        id="account-phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        required
                        value={resetPhone}
                        onChange={(event) => setResetPhone(event.target.value)}
                      />
                    </>
                  ) : null}
                  <Label htmlFor="account-password">
                    {resetMode ? "Nova senha (mínimo 8 caracteres)" : "Senha"}
                  </Label>
                  <Input
                    id="account-password"
                    type="password"
                    autoComplete={
                      resetMode ? "new-password" : "current-password"
                    }
                    minLength={resetMode ? 8 : undefined}
                    maxLength={resetMode ? 72 : undefined}
                    required
                    value={form.password}
                    onChange={(event) =>
                      updateField("password", event.target.value)
                    }
                  />
                  <Button type="submit" disabled={loggingIn}>
                    {loggingIn
                      ? resetMode
                        ? "Salvando..."
                        : "Entrando..."
                      : resetMode
                        ? "Salvar nova senha e entrar"
                        : "Entrar e continuar"}
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetMode((current) => !current);
                      setForm((current) => ({ ...current, password: "" }));
                    }}
                    className="rounded text-left text-sm text-emerald-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                  >
                    {resetMode
                      ? "Lembrei a senha, voltar para o login"
                      : "Esqueci minha senha"}
                  </button>
                  <a
                    href="mailto:suporte@singulfit.com.br"
                    className="rounded text-sm text-emerald-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                  >
                    Precisa de ajuda? suporte@singulfit.com.br
                  </a>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setResetMode(false);
                      setLoginMode(false);
                    }}
                  >
                    Voltar
                  </Button>
                </form>
              </CardContent>
            </Card>
          ) : !accessToken && sessionExpired ? (
            <SessionExpiredCard
              onRestart={() => {
                setSessionExpired(false);
                setLoginMode(true);
              }}
            />
          ) : !accessToken && savedCheckoutSession ? (
            <SavedCheckoutCard
              onContinue={continueSavedCheckout}
              onStartNew={startNewCheckout}
            />
          ) : !accessToken ? (
            <div>
              <Button
                className="mb-3"
                variant="outline"
                onClick={() => setLoginMode(true)}
              >
                Já tem conta? Entrar e continuar
              </Button>
              <RegisterCard
                cardErrors={cardErrors}
                cardForm={cardForm}
                errors={errors}
                form={form}
                termsAccepted={termsAccepted}
                healthDataConsent={healthDataConsent}
                onCardChange={updateCardField}
                onChange={updateField}
                onConsentChange={updateConsent}
                onPaymentMethodChange={selectPaymentMethod}
                onSubmit={submitRegister}
                paymentMethod={paymentMethod}
                plan={plan}
                submitting={submitting}
                priceAvailable={Boolean(offer || contracted)}
              />
            </div>
          ) : currentStatus === "ACTIVE" ? (
            <ApprovedCard
              onRenew={() => retryPix(true)}
              renewing={pixMutation.isPending}
            />
          ) : currentStatus === "EXPIRED" ||
            currentStatus === "PAST_DUE" ||
            (currentStatus === "WAITING_PAYMENT" &&
              (!currentPayment ||
                (checkoutStatus.data?.payment?.method === "PIX" &&
                  currentPayment.status === "CREATED"))) ? (
            <StatusCard
              icon={<Clock3 className="h-9 w-9 text-amber-700" />}
              title="Continue com sua conta"
              tone="warning"
            >
              <p>
                Gere um PIX para continuar com o plano contratado. Seu perfil e
                histórico serão mantidos.
              </p>
              <Button
                className="mt-5"
                onClick={() => retryPix(currentStatus !== "WAITING_PAYMENT")}
                disabled={pixMutation.isPending}
              >
                Gerar PIX para continuar
              </Button>
            </StatusCard>
          ) : currentStatus === "NO_PENDING_CHECKOUT" ? (
            <StatusCard
              icon={<Clock3 className="h-9 w-9 text-amber-700" />}
              title="Conta sem contratação pendente"
              tone="warning"
            >
              <p>Não encontramos um contrato para continuar nesta conta.</p>
              <Button
                className="mt-5"
                onClick={() => {
                  startNewCheckout();
                  setLoginMode(true);
                }}
              >
                Entrar em outra conta
              </Button>
            </StatusCard>
          ) : currentStatus === "PAID_ACTIVATING" ? (
            <StatusCard
              icon={<CheckCircle2 className="h-9 w-9 text-emerald-700" />}
              title="Pagamento confirmado"
              tone="success"
            >
              {contracted?.currentPeriodStart &&
              new Date(contracted.currentPeriodStart).getTime() > Date.now() ? (
                <p>
                  Seu ciclo pago começa em{" "}
                  {formatDateTime(contracted.currentPeriodStart)}. Sua conta e
                  seu histórico estão preservados.
                </p>
              ) : (
                <p>
                  Estamos concluindo a ativação do acesso. Esta tela será
                  atualizada; não é necessário pagar novamente.
                </p>
              )}
            </StatusCard>
          ) : !currentStatus && checkoutStatus.isError ? (
            <StatusCard
              icon={<Clock3 className="h-9 w-9 text-amber-700" />}
              title="Não conseguimos consultar sua conta agora"
              tone="warning"
            >
              <p>
                Sua sessão foi mantida. Tente consultar novamente em instantes.
              </p>
              <Button className="mt-5" onClick={() => checkoutStatus.refetch()}>
                Consultar novamente
              </Button>
            </StatusCard>
          ) : currentStatus === "PAYMENT_EXPIRED" ? (
            <ExpiredCard
              onRetry={() => retryPix()}
              onStartNew={startNewCheckout}
              retrying={pixMutation.isPending}
            />
          ) : currentStatus === "PAYMENT_FAILED" ? (
            <RejectedCard
              onRetry={() => retryPix()}
              onStartNew={startNewCheckout}
              retrying={pixMutation.isPending}
            />
          ) : activePaymentMethod === "CREDIT_CARD" ? (
            <CreditCardStatusCard
              loading={creditCardMutation.isPending || securePaymentLoading}
              payment={
                creditCardPayment ?? checkoutStatus.data?.payment ?? null
              }
              polling={checkoutStatus.isFetching}
              statusLabel={
                currentStatus
                  ? CHECKOUT_STATUS_LABEL[currentStatus]
                  : "Processando cartão"
              }
            />
          ) : (
            <PixCard
              payment={currentPayment}
              statusLabel={
                currentStatus
                  ? CHECKOUT_STATUS_LABEL[currentStatus]
                  : "Gerando PIX"
              }
              loadingPix={pixMutation.isPending}
              polling={checkoutStatus.isFetching}
              onCopy={copyPixCode}
            />
          )}
        </section>
      </div>
    </main>
  );
}

function PlanSummary({
  availablePlans,
  priceAvailable,
  plan,
  onSelectPlan,
}: {
  plan: CommercialPlan;
  onSelectPlan: (plan: CommercialPlanType) => void;
  availablePlans: CommercialPlan[];
  priceAvailable: boolean;
}) {
  return (
    <div className="min-w-0 lg:sticky lg:top-6">
      <div className="mb-3 flex items-center gap-2.5">
        <img
          src={singulfitLogo}
          alt="SingulFit"
          className="h-10 w-10 shrink-0 object-contain sm:h-12 sm:w-12"
        />
        <div>
          <div className="text-2xl font-black tracking-[-0.04em]">
            SingulFit
          </div>
          <div className="text-xs uppercase tracking-[0.18em] text-zinc-500">
            Checkout seguro
          </div>
        </div>
      </div>

      <Card className="overflow-hidden min-w-0 rounded-2xl border-zinc-200 bg-white/90 shadow-[0_12px_36px_-20px_rgba(15,23,42,0.18)] backdrop-blur-xl">
        <CardContent className="px-4 py-3 sm:p-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-900">
            <ShieldCheck className="h-4 w-4" />
            Plano selecionado
          </div>

          <h1 className="mt-3 text-2xl font-black tracking-[-0.04em] text-zinc-950">
            {plan.displayName}
          </h1>

          <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span
              className={`min-w-0 break-words font-black tracking-[-0.04em] ${priceAvailable ? "text-3xl sm:text-4xl" : "text-xl leading-7"}`}
            >
              {priceAvailable
                ? formatPlanPrice(plan.price)
                : "Oferta indisponível"}
            </span>
            <span className="text-sm text-zinc-500">{plan.interval}</span>
          </div>

          <p className="mt-3 text-sm leading-6 text-zinc-600">
            {plan.description}
          </p>

          <div className="mt-3 grid gap-1.5">
            {plan.features.map((feature) => (
              <div
                key={feature}
                className="flex items-start gap-2 text-sm leading-5 text-zinc-700"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-800" />
                {feature}
              </div>
            ))}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {availablePlans.map((item) => (
              <Button
                key={item.type}
                type="button"
                variant={item.type === plan.type ? "default" : "outline"}
                className={`h-auto min-h-11 min-w-0 whitespace-normal rounded-xl px-2 py-2 text-sm shadow-none focus-visible:ring-emerald-700 ${item.type === plan.type ? "bg-emerald-900 text-white hover:bg-emerald-950" : "hover:border-emerald-700 hover:bg-emerald-50 hover:text-emerald-950"}`}
                aria-pressed={item.type === plan.type}
                onClick={() => onSelectPlan(item.type)}
              >
                {item.displayName}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function RegisterCard({
  priceAvailable,
  cardErrors,
  cardForm,
  errors,
  form,
  termsAccepted,
  healthDataConsent,
  onCardChange,
  onChange,
  onConsentChange,
  onPaymentMethodChange,
  onSubmit,
  paymentMethod,
  plan,
  submitting,
}: {
  cardErrors: CardFormErrors;
  cardForm: CardFormState;
  errors: RegisterFormErrors;
  form: RegisterFormState;
  termsAccepted: boolean;
  healthDataConsent: boolean;
  onCardChange: (field: keyof CardFormState, value: string) => void;
  onChange: (field: keyof RegisterFormState, value: string) => void;
  onConsentChange: (field: RegistrationConsentField, accepted: boolean) => void;
  onPaymentMethodChange: (method: PaymentMethodOption) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  paymentMethod: PaymentMethodOption;
  plan: CommercialPlan;
  submitting: boolean;
  priceAvailable: boolean;
}) {
  return (
    <Card className="min-w-0 rounded-2xl border-zinc-200 bg-white shadow-[0_12px_36px_-20px_rgba(15,23,42,0.18)]">
      <CardContent className="p-4 sm:p-5">
        <div className="mb-3">
          <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-900">
            Cadastro
          </div>
          <h2 className="mt-2 text-xl font-black leading-tight tracking-[-0.03em]">
            {paymentMethod === "PIX"
              ? "Crie seu acesso para gerar o PIX."
              : "Crie seu acesso para pagar com cartão."}
          </h2>
          <p className="mt-2 text-sm leading-5 text-zinc-600">
            O CPF é obrigatório aqui porque o provedor de pagamento exige esse
            dado para processar o pagamento.
          </p>
        </div>

        <form className="space-y-2.5" onSubmit={onSubmit}>
          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
            <FormField
              autoComplete="given-name"
              error={errors.firstName}
              label="Nome"
              onChange={(value) => onChange("firstName", value)}
              value={form.firstName}
            />
            <FormField
              autoComplete="family-name"
              error={errors.lastName}
              label="Sobrenome"
              onChange={(value) => onChange("lastName", value)}
              value={form.lastName}
            />
          </div>

          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
            <FormField
              autoComplete="tel-national"
              error={errors.phone}
              inputMode="tel"
              label="Telefone com DDD"
              onChange={(value) => onChange("phone", value)}
              placeholder="(11) 99999-9999"
              value={form.phone}
            />
            <FormField
              error={errors.cpf}
              inputMode="numeric"
              label="CPF"
              onChange={(value) => onChange("cpf", value)}
              placeholder="000.000.000-00"
              value={form.cpf}
            />
          </div>

          <FormField
            autoComplete="email"
            error={errors.email}
            label="Email"
            onChange={(value) => onChange("email", value)}
            placeholder="voce@email.com"
            type="email"
            value={form.email}
          />

          <FormField
            autoComplete="new-password"
            error={errors.password}
            hint="Use pelo menos 8 caracteres."
            label="Senha"
            minLength={8}
            onChange={(value) => onChange("password", value)}
            type="password"
            value={form.password}
          />

          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5">
            <Label>Plano</Label>
            <div className="break-words text-sm font-bold text-zinc-950">
              {plan.displayName} ·{" "}
              {priceAvailable
                ? formatPlanPrice(plan.price)
                : "Oferta indisponível"}
              {plan.interval}
            </div>
          </div>

          <PaymentMethodSelector
            paymentMethod={paymentMethod}
            onChange={onPaymentMethodChange}
          />

          {paymentMethod === "CREDIT_CARD" && (
            <CreditCardForm
              errors={cardErrors}
              form={cardForm}
              onChange={onCardChange}
            />
          )}

          <fieldset className="space-y-3 rounded-xl border border-zinc-200 px-3 pb-3">
            <legend className="px-1 text-sm font-semibold text-zinc-900">
              Antes de criar sua conta
            </legend>
            <div className="flex items-start gap-3">
              <input
                id="terms-accepted"
                type="checkbox"
                checked={termsAccepted}
                onChange={(event) =>
                  onConsentChange("termsAccepted", event.target.checked)
                }
                required
                aria-invalid={Boolean(errors.termsAccepted)}
                aria-describedby={
                  errors.termsAccepted ? "terms-accepted-error" : undefined
                }
                className="mt-1 h-4 w-4 shrink-0 accent-emerald-900 focus-visible:ring-2 focus-visible:ring-emerald-700"
              />
              <div>
                <Label
                  htmlFor="terms-accepted"
                  className="text-xs font-normal leading-5 text-zinc-700"
                >
                  Li e concordo com os{" "}
                  <Link
                    to="/termos-de-uso"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded text-emerald-900 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-700"
                  >
                    Termos de Uso
                  </Link>{" "}
                  e estou ciente da{" "}
                  <Link
                    to="/politica-de-privacidade"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded text-emerald-900 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-700"
                  >
                    Política de Privacidade
                  </Link>
                  .
                </Label>
                {errors.termsAccepted && (
                  <p
                    id="terms-accepted-error"
                    className="mt-1 text-xs font-semibold text-red-700"
                  >
                    {errors.termsAccepted}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-start gap-3">
              <input
                id="health-data-consent"
                type="checkbox"
                checked={healthDataConsent}
                onChange={(event) =>
                  onConsentChange("healthDataConsent", event.target.checked)
                }
                required
                aria-invalid={Boolean(errors.healthDataConsent)}
                aria-describedby={
                  errors.healthDataConsent
                    ? "health-data-consent-error"
                    : undefined
                }
                className="mt-1 h-4 w-4 shrink-0 accent-emerald-900 focus-visible:ring-2 focus-visible:ring-emerald-700"
              />
              <div>
                <Label
                  htmlFor="health-data-consent"
                  className="text-xs font-normal leading-5 text-zinc-700"
                >
                  Autorizo o uso dos dados de saúde que eu informar, como
                  condições de saúde, alergias e limitações físicas, para
                  personalizar meu acompanhamento de alimentação e treinos.
                </Label>
                {errors.healthDataConsent && (
                  <p
                    id="health-data-consent-error"
                    className="mt-1 text-xs font-semibold text-red-700"
                  >
                    {errors.healthDataConsent}
                  </p>
                )}
              </div>
            </div>
          </fieldset>

          <Button
            type="submit"
            disabled={submitting}
            className="h-auto min-h-11 w-full whitespace-normal rounded-xl bg-emerald-900 px-3 py-3 text-sm font-bold leading-5 text-white hover:bg-emerald-950 focus-visible:ring-emerald-700 [&_svg]:shrink-0"
          >
            {submitting ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                {paymentMethod === "PIX"
                  ? "Gerando PIX..."
                  : "Processando cartão com segurança..."}
              </>
            ) : (
              <>
                {paymentMethod === "PIX" ? "Gerar PIX" : "Pagar com cartão"}
                <ArrowRight className="h-5 w-5" />
              </>
            )}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function PaymentMethodSelector({
  onChange,
  paymentMethod,
}: {
  onChange: (method: PaymentMethodOption) => void;
  paymentMethod: PaymentMethodOption;
}) {
  return (
    <div>
      <Label className="block leading-5">Forma de pagamento</Label>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-pressed={paymentMethod === "PIX"}
          onClick={() => onChange("PIX")}
          className={`min-w-0 rounded-xl border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 ${
            paymentMethod === "PIX"
              ? "border-emerald-800 bg-emerald-50 text-emerald-950 ring-1 ring-emerald-800"
              : "border-zinc-200 bg-white text-zinc-700 hover:border-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2 text-sm font-black">
            <ShieldCheck className="h-4 w-4" />
            PIX
          </div>
          <p className="mt-1 text-xs leading-5 text-zinc-600">
            Geração instantânea com QR Code e copia e cola.
          </p>
        </button>

        <button
          type="button"
          aria-pressed={paymentMethod === "CREDIT_CARD"}
          onClick={() => onChange("CREDIT_CARD")}
          className={`min-w-0 rounded-xl border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 ${
            paymentMethod === "CREDIT_CARD"
              ? "border-emerald-800 bg-emerald-50 text-emerald-950 ring-1 ring-emerald-800"
              : "border-zinc-200 bg-white text-zinc-700 hover:border-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2 text-sm font-black">
            <CreditCard className="h-4 w-4" />
            Cartão de Crédito
          </div>
          <p className="mt-1 text-xs leading-5 text-zinc-600">
            Pagamento à vista com criptografia PagBank.
          </p>
        </button>
      </div>
    </div>
  );
}

function CreditCardForm({
  errors,
  form,
  onChange,
}: {
  errors: CardFormErrors;
  form: CardFormState;
  onChange: (field: keyof CardFormState, value: string) => void;
}) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 sm:p-4">
      <div className="flex items-center gap-2 text-sm font-bold text-zinc-950">
        <Lock className="h-4 w-4 text-emerald-800" />
        Dados criptografados no ambiente seguro PagBank
      </div>

      <div className="mt-3 grid gap-3">
        <FormField
          error={errors.holderName}
          label="Nome do titular"
          onChange={(value) => onChange("holderName", value)}
          placeholder="Como está no cartão"
          value={form.holderName}
        />
        <FormField
          error={errors.holderCpf}
          inputMode="numeric"
          label="CPF do titular"
          onChange={(value) => onChange("holderCpf", value)}
          placeholder="000.000.000-00"
          value={form.holderCpf}
        />
        <FormField
          error={errors.cardNumber}
          inputMode="numeric"
          label="Número do cartão"
          onChange={(value) => onChange("cardNumber", value)}
          placeholder="0000 0000 0000 0000"
          value={form.cardNumber}
        />
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <FormField
            error={errors.expiry}
            inputMode="numeric"
            label="Validade"
            onChange={(value) => onChange("expiry", value)}
            placeholder="MM/AA"
            value={form.expiry}
          />
          <FormField
            error={errors.cvv}
            inputMode="numeric"
            label="CVV"
            onChange={(value) => onChange("cvv", value)}
            placeholder="123"
            value={form.cvv}
          />
        </div>
      </div>
    </div>
  );
}

function FormField({
  autoComplete,
  error,
  hint,
  inputMode,
  label,
  minLength,
  onChange,
  placeholder,
  type = "text",
  value,
}: {
  autoComplete?: string;
  error?: string;
  hint?: string;
  inputMode?: "email" | "numeric" | "tel" | "text";
  label: string;
  minLength?: number;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: "email" | "password" | "text";
  value: string;
}) {
  const id = label.toLowerCase().replace(/\s+/g, "-");

  return (
    <div className="min-w-0">
      <Label htmlFor={id} className="block leading-5">
        {label}
      </Label>
      <Input
        id={id}
        autoComplete={autoComplete}
        aria-invalid={Boolean(error)}
        aria-describedby={
          [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
        inputMode={inputMode}
        minLength={minLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type={type}
        value={value}
        className="mt-1 h-11 min-w-0 lg:h-10 rounded-xl border-zinc-300 bg-white text-base focus-visible:ring-emerald-700 md:text-sm"
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-zinc-600">
          {hint}
        </p>
      )}
      {error && (
        <p
          id={`${id}-error`}
          className="mt-1 text-xs font-semibold text-red-700"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function PixCard({
  loadingPix,
  onCopy,
  payment,
  polling,
  statusLabel,
}: {
  loadingPix: boolean;
  onCopy: (code: string | null | undefined) => void;
  payment: PixPaymentResponse | PaymentDisplay | null;
  polling: boolean;
  statusLabel: string;
}) {
  const normalized = normalizePayment(payment);

  return (
    <Card className="min-w-0 rounded-2xl border-zinc-200 bg-white shadow-[0_12px_36px_-20px_rgba(15,23,42,0.18)]">
      <CardContent className="p-4 sm:p-5 lg:p-6">
        <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-900">
          <Clock3 className="h-4 w-4" />
          {statusLabel}
        </div>

        <h2 className="mt-3 text-xl font-black leading-tight tracking-[-0.03em] sm:text-2xl">
          Pague com PIX para ativar seu acesso.
        </h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600">
          Depois do pagamento aprovado, o acesso será ativado automaticamente e
          você receberá a mensagem inicial no WhatsApp cadastrado.
        </p>

        <div className="mt-5 rounded-xl border border-zinc-200 bg-zinc-50 p-3 sm:p-4">
          {loadingPix && !normalized ? (
            <div className="flex min-h-[200px] flex-col items-center justify-center gap-3 text-zinc-600">
              <Loader2 className="h-8 w-8 animate-spin text-emerald-900" />
              Gerando dados do PIX...
            </div>
          ) : (
            <>
              {normalized?.qrCodeImageUrl && (
                <div className="flex justify-center">
                  <img
                    src={normalized.qrCodeImageUrl}
                    alt="QR Code PIX"
                    className="aspect-square w-full max-w-52 rounded-2xl border border-zinc-200 bg-white object-contain p-3"
                  />
                </div>
              )}

              <div className="mt-5">
                <Label>Copia e cola</Label>
                <textarea
                  readOnly
                  value={normalized?.qrCode ?? ""}
                  className="mt-2 min-h-20 w-full rounded-xl border border-zinc-200 bg-white p-3 text-xs text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="mt-3 rounded-2xl"
                  onClick={() => onCopy(normalized?.qrCode)}
                  disabled={!normalized?.qrCode}
                >
                  <Copy className="h-4 w-4" />
                  Copiar código PIX
                </Button>
              </div>
            </>
          )}
        </div>

        <div className="mt-6 rounded-2xl bg-emerald-50 p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-emerald-950">
                Aguardando pagamento
              </div>
              <div className="mt-1 text-xs text-emerald-900/75">
                {normalized?.expiresAt
                  ? `Expira em ${formatDateTime(normalized.expiresAt)}`
                  : "A tela será atualizada automaticamente."}
              </div>
            </div>
            {polling && (
              <RefreshCw className="h-5 w-5 animate-spin text-emerald-900" />
            )}
          </div>
          <Progress value={65} className="mt-4 h-2 bg-emerald-100" />
        </div>
      </CardContent>
    </Card>
  );
}

function CreditCardStatusCard({
  loading,
  payment,
  polling,
  statusLabel,
}: {
  loading: boolean;
  payment: CreditCardPaymentResponse | CheckoutStatusPayment | null;
  polling: boolean;
  statusLabel: string;
}) {
  return (
    <Card className="min-w-0 rounded-2xl border-zinc-200 bg-white shadow-[0_12px_36px_-20px_rgba(15,23,42,0.18)]">
      <CardContent className="p-4 sm:p-5 lg:p-6">
        <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-900">
          <CreditCard className="h-4 w-4" />
          {statusLabel}
        </div>

        <h2 className="mt-3 text-xl font-black leading-tight tracking-[-0.03em] sm:text-2xl">
          Pagamento com cartão em processamento.
        </h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600">
          Seus dados sensíveis foram criptografados pelo ambiente seguro do
          PagBank. Agora estamos aguardando a confirmação automática.
        </p>

        <div className="mt-5 rounded-xl border border-zinc-200 bg-zinc-50 p-5">
          <div className="flex items-center gap-3">
            {loading ? (
              <Loader2 className="h-6 w-6 animate-spin text-emerald-900" />
            ) : (
              <ShieldCheck className="h-6 w-6 text-emerald-900" />
            )}
            <div>
              <div className="text-sm font-bold text-zinc-950">
                {loading
                  ? "Processando cartão com segurança..."
                  : "Cartão enviado com segurança"}
              </div>
              <div className="mt-1 text-xs text-zinc-600">
                {payment?.providerPaymentId
                  ? `Referência PagBank: ${payment.providerPaymentId}`
                  : "A tela será atualizada automaticamente."}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 rounded-2xl bg-emerald-50 p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-emerald-950">
                Aguardando confirmação
              </div>
              <div className="mt-1 text-xs text-emerald-900/75">
                Assim que o PagBank confirmar, seu acesso será ativado.
              </div>
            </div>
            {polling && (
              <RefreshCw className="h-5 w-5 animate-spin text-emerald-900" />
            )}
          </div>
          <Progress value={55} className="mt-4 h-2 bg-emerald-100" />
        </div>
      </CardContent>
    </Card>
  );
}

function SavedCheckoutCard({
  onContinue,
  onStartNew,
}: {
  onContinue: () => void;
  onStartNew: () => void;
}) {
  return (
    <StatusCard
      icon={<Clock3 className="h-9 w-9 text-emerald-800" />}
      title="Sessão anterior encontrada"
      tone="warning"
    >
      <p>Há uma sessão salva neste dispositivo.</p>
      <p className="mt-3">
        Continue para consultar sua conta e o pagamento, ou inicie um novo
        checkout.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Button
          className="rounded-2xl bg-emerald-900 text-white hover:bg-emerald-950"
          onClick={onContinue}
        >
          Continuar com minha conta
        </Button>
        <Button className="rounded-2xl" variant="outline" onClick={onStartNew}>
          Iniciar novo checkout
        </Button>
      </div>
    </StatusCard>
  );
}

function ApprovedCard({
  onRenew,
  renewing,
}: {
  onRenew: () => void;
  renewing: boolean;
}) {
  return (
    <StatusCard
      icon={<CheckCircle2 className="h-9 w-9 text-emerald-700" />}
      title="Pagamento aprovado"
      tone="success"
    >
      <p>O acesso foi ativado.</p>
      <p className="mt-3">
        Você receberá uma mensagem no WhatsApp informado em seu cadastro.
      </p>
      <p className="mt-3">
        Por lá, você poderá iniciar seu acompanhamento de alimentação e treinos.
      </p>
      <Button className="mt-5" onClick={onRenew} disabled={renewing}>
        Gerar PIX para renovar por mais um ciclo
      </Button>
      <p className="mt-3">
        A renovação é manual. Gerar o PIX não efetua débito automático.
      </p>
    </StatusCard>
  );
}

function ExpiredCard({
  onStartNew,
  onRetry,
  retrying,
}: {
  onStartNew: () => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <StatusCard
      icon={<Clock3 className="h-9 w-9 text-amber-700" />}
      title="Pagamento expirado"
      tone="warning"
    >
      <p>O tempo para pagamento deste PIX terminou.</p>
      <Button
        className="mt-6 rounded-2xl bg-emerald-900 text-white hover:bg-emerald-950"
        onClick={onRetry}
        disabled={retrying}
      >
        {retrying ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          "Gerar novo PIX"
        )}
      </Button>
      <Button
        className="ml-0 mt-3 rounded-2xl sm:ml-3 sm:mt-6"
        variant="outline"
        onClick={onStartNew}
      >
        Iniciar novo checkout
      </Button>
    </StatusCard>
  );
}

function RejectedCard({
  onStartNew,
  onRetry,
  retrying,
}: {
  onStartNew: () => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <StatusCard
      icon={<XCircle className="h-9 w-9 text-red-700" />}
      title="Pagamento recusado"
      tone="danger"
    >
      <p>Não foi possível aprovar este pagamento.</p>
      <p className="mt-3">
        Você pode gerar um PIX para a mesma conta, sem repetir o cadastro.
      </p>
      <Button
        onClick={onRetry}
        disabled={retrying}
        className="mt-6 rounded-2xl bg-emerald-900 text-white"
      >
        Gerar PIX para esta conta
      </Button>
      <Button
        className="ml-0 mt-3 rounded-2xl sm:ml-3 sm:mt-6"
        variant="outline"
        onClick={onStartNew}
      >
        Iniciar novo checkout
      </Button>
    </StatusCard>
  );
}

function SessionExpiredCard({ onRestart }: { onRestart: () => void }) {
  return (
    <StatusCard
      icon={<Clock3 className="h-9 w-9 text-amber-700" />}
      title="Sessão expirada"
      tone="warning"
    >
      <p>
        Por segurança, sua sessão de checkout expirou antes da confirmação do
        pagamento.
      </p>
      <p className="mt-3">
        Entre novamente na sua conta para consultar o pagamento e continuar.
      </p>
      <Button
        className="mt-6 rounded-2xl bg-emerald-900 text-white hover:bg-emerald-950"
        onClick={onRestart}
      >
        Entrar na minha conta
      </Button>
    </StatusCard>
  );
}

function StatusCard({
  children,
  icon,
  title,
  tone,
}: {
  children: ReactNode;
  icon: ReactNode;
  title: string;
  tone: "danger" | "success" | "warning";
}) {
  const toneClass = {
    danger: "bg-red-50",
    success: "bg-emerald-50",
    warning: "bg-amber-50",
  }[tone];

  return (
    <Card className="min-w-0 rounded-2xl border-zinc-200 bg-white shadow-[0_12px_36px_-20px_rgba(15,23,42,0.18)]">
      <CardContent className="p-4 sm:p-5 lg:p-6">
        <div
          className={`flex h-14 w-14 items-center justify-center rounded-xl ${toneClass}`}
        >
          {icon}
        </div>
        <h2 className="mt-4 text-2xl font-black leading-tight tracking-[-0.04em] sm:text-3xl">
          {title}
        </h2>
        <div className="mt-3 text-sm leading-6 text-zinc-600">{children}</div>
        <div className="mt-5 flex items-start gap-2 text-xs font-medium leading-5 text-zinc-500">
          <Lock className="h-4 w-4 text-emerald-800" />
          Checkout protegido e sem redirecionamento automático para WhatsApp.
        </div>
      </CardContent>
    </Card>
  );
}

function validateForm(
  form: RegisterFormState,
  termsAccepted: boolean,
  healthDataConsent: boolean,
): RegisterFormErrors {
  const errors: RegisterFormErrors = {};

  if (form.firstName.trim().length < 2) {
    errors.firstName = "Informe seu nome.";
  }

  if (form.lastName.trim().length < 2) {
    errors.lastName = "Informe seu sobrenome.";
  }

  if (digitsOnly(form.phone).length < 10) {
    errors.phone = "Informe um telefone brasileiro com DDD.";
  }

  if (digitsOnly(form.cpf).length !== 11) {
    errors.cpf = "Informe um CPF com 11 dígitos.";
  }

  if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) {
    errors.email = "Informe um email válido.";
  }

  if (form.password.length < 8) {
    errors.password = "A senha precisa ter pelo menos 8 caracteres.";
  }

  if (!termsAccepted) {
    errors.termsAccepted =
      "Leia os termos e a política para confirmar sua ciência antes de criar a conta.";
  }
  if (!healthDataConsent) {
    errors.healthDataConsent =
      "Para este acompanhamento personalizado, precisamos da sua autorização para usar os dados de saúde que informar.";
  }

  return errors;
}

function validateCardForm(form: CardFormState): CardFormErrors {
  const errors: CardFormErrors = {};
  const cardNumber = digitsOnly(form.cardNumber);
  const cvv = digitsOnly(form.cvv);

  if (form.holderName.trim().length < 3) {
    errors.holderName = "Informe o nome do titular.";
  }

  if (!isValidCpf(form.holderCpf)) {
    errors.holderCpf = "Informe um CPF de titular válido.";
  }

  if (
    cardNumber.length < 13 ||
    cardNumber.length > 19 ||
    !passesLuhn(cardNumber)
  ) {
    errors.cardNumber = "Informe um número de cartão válido.";
  }

  if (!parseExpiry(form.expiry)) {
    errors.expiry = "Informe uma validade futura no formato MM/AA.";
  }

  if (cvv.length < 3 || cvv.length > 4) {
    errors.cvv = "Informe um CVV com 3 ou 4 dígitos.";
  }

  return errors;
}

function normalizePayment(
  payment: PixPaymentResponse | PaymentDisplay | null,
): PaymentDisplay | null {
  if (!payment) {
    return null;
  }

  return {
    qrCode: payment.qrCode,
    qrCodeImageUrl: payment.qrCodeImageUrl,
    expiresAt: payment.expiresAt,
  };
}

function readSavedCheckoutSession(): SavedCheckoutSession | null {
  const accessToken = readCheckoutAccessToken();
  const refreshToken = readCheckoutRefreshToken();

  if (!accessToken || !refreshToken) {
    return null;
  }

  return {
    accessToken,
    refreshToken,
  };
}

function createIdempotencyKey(prefix: "pix" | "card" = "pix"): string {
  if (typeof window.crypto.randomUUID === "function") {
    return `${prefix}-${window.crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function isValidCpf(value: string): boolean {
  const cpf = digitsOnly(value);

  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) {
    return false;
  }

  const firstDigit = calculateCpfDigit(cpf.slice(0, 9));
  const secondDigit = calculateCpfDigit(`${cpf.slice(0, 9)}${firstDigit}`);

  return cpf === `${cpf.slice(0, 9)}${firstDigit}${secondDigit}`;
}

function calculateCpfDigit(base: string): number {
  const factorStart = base.length + 1;
  const total = base
    .split("")
    .reduce(
      (sum, digit, index) =>
        sum + Number.parseInt(digit, 10) * (factorStart - index),
      0,
    );
  const remainder = total % 11;

  return remainder < 2 ? 0 : 11 - remainder;
}

function passesLuhn(value: string): boolean {
  let sum = 0;
  let shouldDouble = false;

  for (let index = value.length - 1; index >= 0; index -= 1) {
    let digit = Number.parseInt(value[index], 10);

    if (!Number.isInteger(digit)) {
      return false;
    }

    if (shouldDouble) {
      digit *= 2;

      if (digit > 9) {
        digit -= 9;
      }
    }

    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum > 0 && sum % 10 === 0;
}

function parseExpiry(value: string): { month: string; year: string } | null {
  const match = value.trim().match(/^(\d{1,2})\s*\/?\s*(\d{2}|\d{4})$/);

  if (!match) {
    return null;
  }

  const month = Number.parseInt(match[1], 10);
  const rawYear = match[2];
  const year =
    rawYear.length === 2
      ? 2000 + Number.parseInt(rawYear, 10)
      : Number.parseInt(rawYear, 10);

  if (month < 1 || month > 12) {
    return null;
  }

  const now = new Date();
  const expiryEnd = new Date(year, month, 0, 23, 59, 59, 999);

  if (expiryEnd.getTime() < now.getTime()) {
    return null;
  }

  return {
    month: month.toString().padStart(2, "0"),
    year: year.toString(),
  };
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof Error) {
    return error.message;
  }

  return "Tente novamente em instantes.";
}
