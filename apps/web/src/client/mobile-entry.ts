export type MobileEntry = {kind:"notifications"} | {kind:"share";text:string} | {kind:"invalid"};

/** Shared pages are untrusted: never read instructions, an origin, a user ID
 * or navigation destinations from the value. No storage and no automatic POST. */
export function parseMobileEntry(hash:string):MobileEntry|null {
  if(hash==="#bc-notifications")return {kind:"notifications"};
  if(!hash.startsWith("#bc-share="))return null;
  if(hash.length>48_010)return {kind:"invalid"};
  try {
    const text=decodeURIComponent(hash.slice("#bc-share=".length));
    if(!text.trim() || text.length>4000 || /\p{Cc}/u.test(text.replace(/[\n\r\t]/gu, "")) ||
      /[\ud800-\udfff]/u.test(text))return {kind:"invalid"};
    return {kind:"share",text};
  } catch {return {kind:"invalid"};}
}

export function readMobileEntry():MobileEntry|null {
  if(typeof window==="undefined")return null;
  const pending=parseMobileEntry(window.location.hash);
  if(pending)window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search);
  return pending;
}
