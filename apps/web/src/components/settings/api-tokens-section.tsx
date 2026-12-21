import type { ApiToken, ApiTokenScope } from "@fd/contracts";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Plus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/domain/empty-state";
import { ErrorState } from "@/components/domain/error-state";
import { FormField } from "@/components/domain/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatDateTime } from "@/lib/format";
import { useCreateApiTokenMutation, useRevokeApiTokenMutation } from "@/lib/mutations";
import { apiTokensQueryOptions } from "@/lib/queries";

import { SettingsCard, SettingsRow } from "./settings-section";

const SCOPE_LABELS: Record<ApiTokenScope, string> = {
  read: "Só leitura",
  read_write: "Leitura e categorização",
};

const EXPIRY_OPTIONS = [
  { value: "90", label: "90 dias" },
  { value: "365", label: "1 ano" },
  { value: "never", label: "Sem validade" },
] as const;

/** Tokens de `/api/v1`: criar, conferir o último uso e revogar. */
export function ApiTokensSection() {
  const tokensQuery = useQuery(apiTokensQueryOptions);
  const tokens = tokensQuery.data?.data ?? [];

  return (
    <SettingsCard
      title="Acesso por API"
      description="Tokens para um assistente ou programa seu consultar o Lumen."
      action={<CreateTokenDialog />}
    >
      {tokensQuery.isPending ? (
        <div className="space-y-2 p-4" aria-hidden="true">
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-2.5 w-64" />
        </div>
      ) : tokensQuery.isError ? (
        <div className="p-4">
          <ErrorState
            compact
            className="border-0 bg-transparent px-0"
            title="Não foi possível carregar os tokens"
            error={tokensQuery.error}
            onRetry={() => void tokensQuery.refetch()}
            isRetrying={tokensQuery.isFetching}
          />
        </div>
      ) : tokens.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={KeyRound}
            title="Nenhum token criado"
            description="Só você acessa seus dados."
            compact
            className="border-0 bg-transparent px-0 py-6"
          />
        </div>
      ) : (
        tokens.map((token) => (
          <SettingsRow
            key={token.id}
            label={token.name}
            description={describeToken(token)}
            control={<RevokeTokenDialog token={token} />}
          />
        ))
      )}
    </SettingsCard>
  );
}

function describeToken(token: ApiToken): string {
  const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now();
  return [
    `Final ${token.tokenHint}`,
    SCOPE_LABELS[token.scope],
    token.expiresAt === null
      ? "sem validade"
      : `${expired ? "expirou" : "expira"} em ${formatDate(token.expiresAt)}`,
    token.lastUsedAt ? `último uso ${formatDateTime(token.lastUsedAt)}` : "nunca usado",
  ].join(" · ");
}

function CreateTokenDialog() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiTokenScope>("read");
  const [expiry, setExpiry] = useState<string>("365");
  /** Só existe enquanto o diálogo está aberto; o servidor não devolve de novo. */
  const [token, setToken] = useState<string | null>(null);
  const mutation = useCreateApiTokenMutation();

  function changeOpen(next: boolean) {
    if (mutation.isPending) return;
    setOpen(next);
    if (next) {
      setName("");
      setScope("read");
      setExpiry("365");
    }
    setToken(null);
    mutation.reset();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim() === "" || mutation.isPending) return;
    mutation.mutate(
      {
        name: name.trim(),
        scope,
        expiresInDays: expiry === "never" ? null : Number(expiry),
      },
      { onSuccess: (data) => setToken(data.token) },
    );
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Plus aria-hidden="true" />
          Criar token
        </Button>
      </DialogTrigger>
      {/* Com o token na tela, um clique fora não pode descartá-lo sem querer. */}
      <DialogContent
        onInteractOutside={(event) => {
          if (token !== null) event.preventDefault();
        }}
      >
        {token === null ? (
          <form onSubmit={submit} className="grid gap-5">
            <DialogHeader>
              <DialogTitle>Criar token de acesso</DialogTitle>
              <DialogDescription>
                Quem tiver o token vê suas contas e transações. Ele nunca altera valor, data ou
                conta.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              <FormField id={`${id}-name`} label="Nome" hint="Para lembrar quem usa este token.">
                <Input
                  id={`${id}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={60}
                  autoComplete="off"
                  placeholder="Meu assistente"
                />
              </FormField>
              <FormField id={`${id}-scope`} label="Permissão">
                <Select value={scope} onValueChange={(value) => setScope(value as ApiTokenScope)}>
                  <SelectTrigger id={`${id}-scope`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(SCOPE_LABELS) as ApiTokenScope[]).map((value) => (
                      <SelectItem key={value} value={value}>
                        {SCOPE_LABELS[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id={`${id}-expiry`} label="Validade">
                <Select value={expiry} onValueChange={setExpiry}>
                  <SelectTrigger id={`${id}-expiry`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => changeOpen(false)}
                disabled={mutation.isPending}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={name.trim() === "" || mutation.isPending}>
                {mutation.isPending ? "Criando…" : "Criar token"}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <CreatedToken token={token} onDone={() => changeOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreatedToken({ token, onDone }: { token: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      toast.error("Não foi possível copiar", { description: "Selecione o token e copie." });
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Copie o token agora</DialogTitle>
        <DialogDescription>
          Ele não aparece de novo. Guarde num cofre de senhas; se perder, revogue e crie outro.
        </DialogDescription>
      </DialogHeader>
      <Input
        readOnly
        value={token}
        aria-label="Token criado"
        className="font-mono text-xs"
        onFocus={(event) => event.target.select()}
      />
      <DialogFooter>
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copiado" : "Copiar"}
        </Button>
        <Button onClick={onDone}>Já guardei</Button>
      </DialogFooter>
    </>
  );
}

function RevokeTokenDialog({ token }: { token: ApiToken }) {
  const [open, setOpen] = useState(false);
  const mutation = useRevokeApiTokenMutation();

  return (
    <Dialog open={open} onOpenChange={(next) => !mutation.isPending && setOpen(next)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Revogar ${token.name}`}>
          Revogar
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Revogar “{token.name}”?</DialogTitle>
          <DialogDescription>
            O que usa este token perde o acesso na hora. Não dá para desfazer.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={mutation.isPending}>
            Cancelar
          </Button>
          <Button
            variant="destructive"
            onClick={() => mutation.mutate(token.id, { onSuccess: () => setOpen(false) })}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Revogando…" : "Revogar token"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
