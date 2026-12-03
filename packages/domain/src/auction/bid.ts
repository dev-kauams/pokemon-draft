/**
 * Regras puras de lance (README RF-09, RF-10, RF-11).
 * Sem I/O, sem dependência de banco: o backend reexecuta estas funções
 * dentro da transação que confirma o lance.
 */

export interface BidValidationInput {
  /** Saldo atual do participante. */
  balance: number;
  /** Vagas ainda não preenchidas na equipe do participante ANTES de adquirir o lote atual. */
  slotsNeeded: number;
  /** Lance mínimo configurado na sala. */
  minBid: number;
  /** Maior lance atual do lote (null se ainda não houve oferta). */
  currentHighestBid: number | null;
  /** Participante que detém o maior lance atual. */
  currentHighestBidderId: string | null;
  /** Participante que está ofertando. */
  bidderId: string;
  /** Valor ofertado. */
  amount: number;
}

export type BidRejectionCode =
  | 'NO_SLOTS'
  | 'SELF_OUTBID'
  | 'NOT_INTEGER'
  | 'BELOW_MINIMUM'
  | 'NOT_ABOVE_HIGHEST'
  | 'INSUFFICIENT_BALANCE'
  | 'EXCEEDS_MAX_BID';

export interface BidValidationError {
  code: BidRejectionCode;
  message: string;
}

export type BidValidationResult =
  | { ok: true; maxBid: number }
  | { ok: false; error: BidValidationError; maxBid: number };

/**
 * RF-10: maxBid = balance - ((slotsNeeded - 1) * minBid)
 * Preserva o mínimo necessário para preencher todas as vagas restantes.
 */
export function computeMaxBid(balance: number, slotsNeeded: number, minBid: number): number {
  if (slotsNeeded <= 0) return 0;
  return balance - (slotsNeeded - 1) * minBid;
}

/**
 * RF-09: valida um lance contra o estado atual do lote e da carteira.
 */
export function validateBid(input: BidValidationInput): BidValidationResult {
  const { balance, slotsNeeded, minBid, currentHighestBid, currentHighestBidderId, bidderId, amount } = input;
  const maxBid = computeMaxBid(balance, slotsNeeded, minBid);

  const fail = (code: BidRejectionCode, message: string): BidValidationResult => ({
    ok: false,
    error: { code, message },
    maxBid,
  });

  if (slotsNeeded <= 0) {
    return fail('NO_SLOTS', 'Você já possui o número máximo de Pokémon.');
  }

  // RF-11: quem detém o maior lance não pode ofertar novamente no mesmo lote.
  if (currentHighestBidderId !== null && currentHighestBidderId === bidderId) {
    return fail('SELF_OUTBID', 'Você já detém o maior lance deste lote.');
  }

  if (!Number.isInteger(amount)) {
    return fail('NOT_INTEGER', 'O valor do lance deve ser um número inteiro.');
  }

  if (amount <= 0) {
    return fail('BELOW_MINIMUM', 'O valor do lance deve ser positivo.');
  }

  if (currentHighestBid === null) {
    if (amount < minBid) {
      return fail('BELOW_MINIMUM', `O lance mínimo é ${minBid}.`);
    }
  } else if (amount <= currentHighestBid) {
    return fail('NOT_ABOVE_HIGHEST', `O lance deve superar o maior lance atual (${currentHighestBid}).`);
  }

  if (amount > balance) {
    return fail('INSUFFICIENT_BALANCE', 'Saldo insuficiente para este lance.');
  }

  if (amount > maxBid) {
    return fail('EXCEEDS_MAX_BID', `O lance máximo permitido é ${maxBid}.`);
  }

  return { ok: true, maxBid };
}
