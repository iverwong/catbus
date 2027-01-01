// Diagnostic hints only. No raw provider text, URL, header, certificate or proxy value leaves this function.
export function handshakeHint(err: unknown, kind: string | undefined, configured: boolean) {
  const text = err instanceof Error ? err.message.slice(0, 4096) : ''
  const hint = (category: string, reason: string) => ({ kind: category, reason, proxy_configured: configured })
  if (kind === 'timeout' || kind === 'abort' || kind === 'dns') return hint(kind, 'TRANSPORT')
  const status = /(?:HTTP(?:\/\d(?:\.\d)?)?(?: error| status)?|unexpected server response|status code)[: =]+(401|403|407|429)\b/i.exec(text)?.[1]
  if (status === '407') return hint('proxy', 'PROXY_AUTH_REQUIRED')
  if (status) return { ...hint('http', 'HTTP_REJECTED'), http_status: Number(status) }
  if (/cert(?:ificate)?[ _-]?(?:has[ _-]?)?expired|expired certificate|invalid peer certificate:\s*expired/i.test(text))
    return hint('tls', 'CERT_EXPIRED')
  if (/not[ _-]?yet[ _-]?valid/i.test(text)) return hint('tls', 'CERT_NOT_YET_VALID')
  if (/altname_invalid|notvalidforname|hostname mismatch|ip address mismatch|not valid for (?:the )?(?:given )?(?:dns )?name/i.test(text))
    return hint('tls', 'CERT_NAME')
  if (/self[ _-]?signed|unknown[ _-]?issuer|unable[ _-]to[ _-](?:get[ _-](?:local[ _-])?issuer|verify[ _-]leaf)|untrusted[ _-]issuer/i.test(text))
    return hint('tls', 'CERT_TRUST')
  if (/certificate[ _-]verify[ _-]failed|invalid peer certificate|cert_untrusted/i.test(text)) return hint('tls', 'CERT_VERIFY')
  if (/wrong[ _-]version[ _-]number|protocol[ _-]version|no shared cipher|unsupported protocol/i.test(text)) return hint('tls', 'TLS_NEGOTIATION')
  if (/(?:ssl|tls).*?(?:handshake|alert)/i.test(text)) return hint('tls', 'TLS_HANDSHAKE')
  if (kind === 'tls' || /\b(?:ssl|tls|certificate)\b/i.test(text)) return hint('tls', 'TLS_UNSPECIFIED')
  return hint(kind ?? 'transport', 'TRANSPORT')
}
