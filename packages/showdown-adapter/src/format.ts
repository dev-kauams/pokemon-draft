import { SHOWDOWN_FORMAT_ID, SHOWDOWN_FORMAT_NAME } from '@pokemon-draft/shared';
import { showdown, showdownVersion } from './showdown.js';
import type { FormatCheckResult } from './types.js';

/**
 * Verifica se o formato configurado existe na versão instalada do Pokémon Showdown
 * e corresponde ao formato esperado (README §2.2).
 *
 * Se o formato não estiver disponível, o chamador deve falhar de forma explícita —
 * nunca trocar silenciosamente para outro formato.
 */
export function checkFormat(formatId: string = SHOWDOWN_FORMAT_ID): FormatCheckResult {
  let name = '';
  let exists = false;
  try {
    const format = showdown().Dex.formats.get(formatId);
    name = format?.name ?? '';
    exists = Boolean(format?.exists);
  } catch {
    exists = false;
  }

  return {
    formatId,
    name,
    exists,
    expectedName: SHOWDOWN_FORMAT_NAME,
    matchesExpected: name === SHOWDOWN_FORMAT_NAME,
  };
}

/**
 * Igual a `checkFormat`, mas lança erro quando o formato está ausente ou divergente.
 * Usado na inicialização do backend e nos testes de integração.
 */
export function assertFormatAvailable(formatId: string = SHOWDOWN_FORMAT_ID): FormatCheckResult {
  const result = checkFormat(formatId);
  if (!result.exists) {
    throw new Error(
      `Formato "${formatId}" não está disponível na versão instalada do Pokémon Showdown. ` +
        `Esperado: "${SHOWDOWN_FORMAT_NAME}".`,
    );
  }
  if (!result.matchesExpected) {
    throw new Error(
      `Formato "${formatId}" resolve para "${result.name}", mas o esperado é "${SHOWDOWN_FORMAT_NAME}".`,
    );
  }
  return result;
}

/** Metadados do formato para registro em partidas. */
export function formatMetadata(formatId: string = SHOWDOWN_FORMAT_ID): {
  formatId: string;
  formatName: string;
  showdownVersion: string;
} {
  const result = assertFormatAvailable(formatId);
  return {
    formatId: result.formatId,
    formatName: result.name,
    showdownVersion: showdownVersion(),
  };
}

export { showdownVersion as getShowdownVersion };
