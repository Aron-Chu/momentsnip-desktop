/**
 * Simple requests in Spanish, Portuguese, French and German, put into the English the rest of this
 * folder reads. It is a word list, not a translator: when a word isn’t on the list, it says which one
 * and nothing is guessed. Words in quotes are never touched.
 */
type Row = readonly [string, string];
type Tongue = { name: string; try: string; rows: readonly Row[] };

const TONGUES: readonly Tongue[] = [
  { name: 'Spanish', try: 'corta los primeros 3 segundos', rows: [
    ['(?:en|a) blanco y negro|blanco y negro', 'black and white'], ['(?:en |a |la )?camara lenta', 'slow motion'], ['a partir (?:de(?:l)?)(?: segundo)? (?=\\d)', 'from here on §'], ['todo (?:menos|excepto|salvo)', 'everything except'], ['(?:todo el|el) (?:video|clip)(?: entero| completo)?', 'the video'],
    ['al doble(?: de (?:la )?velocidad)?|(?:a )?(?:el )?doble (?:de )?velocidad|dos veces mas rapido', 'to double speed'], ['a la mitad(?: de (?:la )?velocidad)?|(?:a )?media velocidad', 'to half speed'], ['(?:la )?musica', 'the music'], ['velocidad normal', 'normal speed'], ['(?:la )?primera mitad', 'the first half'], ['(?:la )?(?:segunda|ultima) mitad', 'the second half'], ['medio segundo', 'half a second'],
    ['mas rapid[oa]', 'faster'], ['mas lent[oa]', 'slower'], ['mas (?:brillante|clar[oa]|luminos[oa])', 'brighter'], ['mas oscur[oa]', 'darker'], ['mas calid[oa]', 'warmer'], ['mas fri[oa]', 'colder'], ['mas (?:alto|fuerte)', 'louder'], ['mas (?:bajo|bajito)', 'quieter'], ['mas cort[oa]', 'shorter'], ['mas contraste', 'more contrast'], ['un poco', 'a bit'], ['pantalla completa', 'fill the screen'],
    ['no (?:cortes|recortes|quites|elimines|borres) nada', 'dont cut anything'], ['no toques', 'dont touch'], ['no cambies', 'dont change'], ['sin (?:sonido|audio)', 'no sound'], ['sin (?:titulo|texto)', 'no title'], ['sin subtitulos', 'no captions'],
    ['(?:cort|recort)(?:a|ar|e|alo|arlo|ame)', 'cut'], ['(?:quit|elimin|borr|sac)(?:a|ar|e|alo|ale|ame)', 'remove'], ['(?:deja|dejar|deje|manten|mantener|conserva|conservar|guarda|quedate con)', 'keep'], ['(?:solo|solamente|unicamente)', 'only'], ['(?:silencia|silenciar|silencialo|mutea|enmudece)', 'mute'], ['aceler(?:a|ar|alo|e)', 'speed up'], ['(?:ralentiz|desaceler)(?:a|ar|alo)', 'slow down'],
    ['(?:ponlo|hazlo|ponla|hazla|dejalo)', 'make it'], ['(?:pon|poner|ponle|ponme|pone|agrega|agregar|anade|anadir|mete)', 'add'], ['(?:cambia|cambiar)', 'change'], ['(?:haz|hacer|que)', 'make'], ['congela(?:r)?', 'freeze'], ['(?:haz )?(?:zoom|acerca(?:te)?)', 'zoom in'],
    ['(?:el |del )?(?:sonido|audio)', 'the sound'], ['(?:el |del )?volumen', 'the volume'], ['(?:el |del |un )?(?:titulo|texto)', 'the title'], ['(?:los )?subtitulos', 'captions'], ['(?:las |los )?(?:pausas|silencios)', 'the pauses'], ['(?:al|en el|del|el) (?:principio|inicio|comienzo)', 'at the start'], ['(?:al|en el|del|el) (?:final|fin)', 'at the end'],
    ['(?:los |las |el |la )?(?:primeros?|primeras?|primer)', 'the first'], ['(?:los |las |el |la )?(?:ultim[oa]s?)', 'the last'], ['(?:segundos?|segs?|s)', 'seconds'], ['minutos?', 'minutes'], ['cuadrado', 'square'], ['vertical', 'vertical'], ['(?:y|e)', 'and'], ['despues (?:de(?:l)?)(?: segundo)?', 'after'], ['antes (?:de(?:l)?)(?: segundo)?', 'before'], ['(?:luego|entonces|despues(?! de))', 'then'], ['pero', 'but'], ['fuera', 'out'], ['(?:el )?resto', 'the rest'], ['horizontal', 'wide'], ['nada', 'anything'], ['todo', 'everything'], ['no', 'dont'],
    ['(?:de|del|desde)(?: el| la)?', 'from'], ['hasta(?: el| la)?(?: segundo)?', 'until'], ['(?:a|al)(?: el| la)?', 'to'], ['entre', 'between'], ['(?:por|durante)', 'for'], ['en(?: el| la)?', 'at'], ['antes', 'before'], ['despues', 'after'], ['(?:el|la|los|las|lo|un|una|me|le|por favor)', ''], ['video|clip', 'video'],
    ['uno', '1'], ['dos', '2'], ['tres', '3'], ['cuatro', '4'], ['cinco', '5'], ['seis', '6'], ['siete', '7'], ['ocho', '8'], ['nueve', '9'], ['diez', '10'], ['doce', '12'], ['quince', '15'], ['veinte', '20'], ['treinta', '30'],
  ] },
  { name: 'Portuguese', try: 'corta os primeiros 3 segundos', rows: [
    ['(?:em |a )?preto e branco', 'black and white'], ['(?:em |a )?camera lenta', 'slow motion'], ['a partir d(?:e|o|os)(?: segundo)? (?=\\d)', 'from here on §'], ['tudo (?:menos|exceto|fora)', 'everything except'], ['(?:todo )?o (?:video|clipe)(?: todo| inteiro)?', 'the video'],
    ['(?:ao |no |pro |para o )?dobro(?: da velocidade)?|velocidade dupla|duas vezes mais rapido', 'to double speed'], ['(?:pela |na |a )?metade da velocidade', 'to half speed'], ['(?:a )?musica', 'the music'], ['velocidade normal', 'normal speed'], ['(?:a )?primeira metade', 'the first half'], ['(?:a )?(?:segunda|ultima) metade', 'the second half'], ['meio segundo', 'half a second'],
    ['mais rapid[oa]', 'faster'], ['mais (?:lent[oa]|devagar)', 'slower'], ['mais (?:brilhante|clar[oa])', 'brighter'], ['mais escur[oa]', 'darker'], ['mais quente', 'warmer'], ['mais fri[oa]', 'colder'], ['mais alto', 'louder'], ['mais baixo', 'quieter'], ['mais curt[oa]', 'shorter'], ['mais contraste', 'more contrast'], ['um pouco', 'a bit'], ['tela cheia', 'fill the screen'],
    ['nao (?:corte|corta|tire|remova) nada', 'dont cut anything'], ['nao (?:mexa|mexe|toque)(?: n[oa])?', 'dont touch the'], ['nao mude', 'dont change'], ['sem (?:som|audio)', 'no sound'], ['sem (?:titulo|texto)', 'no title'], ['sem legendas?', 'no captions'],
    ['(?:cort|recort)(?:a|e|ar)', 'cut'], ['(?:tira|tire|tirar|remove|remova|remover|retira|apaga|apague)', 'remove'], ['(?:deixa|deixe|mantem|mantenha|manter|fica com)', 'keep'], ['(?:so|somente|apenas)', 'only'], ['(?:silencia|silencie|muta|mute|mutar)', 'mute'], ['aceler(?:a|e|ar)', 'speed up'], ['(?:desacelera|desacelere)', 'slow down'],
    ['(?:deixa|faz|faca|coloca) (?:ele|isso)', 'make it'], ['(?:coloca|coloque|colocar|poe|ponha|bota|bote|adiciona|adicione|insere)', 'add'], ['(?:muda|mude|troca)', 'change'], ['(?:faz|faca)', 'make'], ['congela', 'freeze'], ['(?:da |de )?zoom', 'zoom in'],
    ['(?:o |do )?(?:som|audio)', 'the sound'], ['(?:o |do )?volume', 'the volume'], ['(?:o |do |um )?(?:titulo|texto)', 'the title'], ['(?:as |a )?legendas?', 'captions'], ['(?:as |os )?(?:pausas|silencios)', 'the pauses'], ['(?:no|do|o) (?:comeco|inicio)', 'at the start'], ['(?:no|do|o) (?:fim|final)', 'at the end'],
    ['(?:os |as |o |a )?(?:primeir[oa]s?)', 'the first'], ['n[oa]s? ultim[oa]s?', 'in the last'], ['n[oa]s? primeir[oa]s?', 'in the first'], ['(?:os |as |o |a )?(?:ultim[oa]s?)', 'the last'], ['(?:segundos?|segs?|s)', 'seconds'], ['minutos?', 'minutes'], ['quadrado', 'square'], ['vertical', 'vertical'], ['e', 'and'], ['depois d(?:e|o|os)(?: segundo)?', 'after'], ['antes d(?:e|o|os)(?: segundo)?', 'before'], ['(?:depois|entao)', 'then'], ['mas', 'but'], ['fora', 'out'], ['(?:o )?resto', 'the rest'], ['horizontal', 'wide'], ['nada', 'anything'], ['tudo', 'everything'], ['nao', 'dont'],
    ['(?:de|do|da|dos|das|desde)', 'from'], ['ate(?: o| ao)?(?: segundo)?', 'until'], ['(?:aos?|a)(?: o)?', 'to'], ['entre', 'between'], ['(?:por|durante)', 'for'], ['(?:em|no|na)', 'at'], ['(?:o|os|as|um|uma|me|por favor)', ''], ['video|clipe', 'video'],
    ['um', '1'], ['dois|duas', '2'], ['tres', '3'], ['quatro', '4'], ['cinco', '5'], ['seis', '6'], ['sete', '7'], ['oito', '8'], ['nove', '9'], ['dez', '10'], ['doze', '12'], ['quinze', '15'], ['vinte', '20'], ['trinta', '30'],
  ] },
  { name: 'French', try: 'coupe les 3 premières secondes', rows: [
    ['(?:en )?noir et blanc', 'black and white'], ['(?:au |en )?ralenti', 'slow motion'], ['a partir de(?: la)?(?: seconde)? (?=\\d)', 'from here on §'], ['tout sauf', 'everything except'], ['(?:toute )?la video(?: entiere)?|tout le clip|le clip', 'the video'],
    ['(?:en |a )?(?:la )?(?:vitesse )?double(?: vitesse)?|deux fois plus vite', 'to double speed'], ['(?:a )?(?:la )?(?:moitie de la|demi) ?-?vitesse|deux fois moins vite', 'to half speed'], ['(?:la )?musique', 'the music'], ['vitesse normale', 'normal speed'], ['(?:la )?premiere moitie', 'the first half'], ['(?:la )?(?:deuxieme|seconde|derniere) moitie', 'the second half'], ['(?:une )?demi-?seconde', 'half a second'],
    ['plus (?:vite|rapide)', 'faster'], ['plus lent(?:e|ement)?', 'slower'], ['plus (?:clair|claire|lumineux|lumineuse)', 'brighter'], ['plus sombre', 'darker'], ['plus chaud', 'warmer'], ['plus froid', 'colder'], ['plus fort', 'louder'], ['moins fort', 'quieter'], ['plus court', 'shorter'], ['plus de contraste', 'more contrast'], ['un peu', 'a bit'], ['plein ecran', 'fill the screen'],
    ['ne (?:coupe|coupez|supprime|enleve) rien', 'dont cut anything'], ['ne (?:touche|touchez) pas(?: au| a la| a)?', 'dont touch the'], ['ne (?:change|changez) pas', 'dont change'], ['sans (?:son|audio)', 'no sound'], ['sans (?:titre|texte)', 'no title'], ['sans sous-?titres', 'no captions'], ['ne garde que|ne gardez que', 'keep only'],
    ['coup(?:e|ez|er)', 'cut'], ['(?:enlev|supprim|retir|effac)(?:e|ez|er)', 'remove'], ['(?:gard|conserv|laiss)(?:e|ez|er)', 'keep'], ['(?:seulement|uniquement|juste)', 'only'], ['(?:rends?|mets?)(?: la| le)? muette?', 'mute'], ['acceler(?:e|ez|er)', 'speed up'], ['ralenti(?:s|ssez|r)', 'slow down'],
    ['(?:mets|mettez|rends|rendez|fais)-?(?:le|la)', 'make it'], ['(?:mets|mettez|mettre|ajoute|ajoutez|ajouter)', 'add'], ['(?:change|changez|remplace)', 'change'], ['(?:fais|faites|rends)', 'make'], ['(?:fige|gele)', 'freeze'], ['zoom(?:e|ez)?', 'zoom in'],
    ['(?:le |du )?son|l audio', 'the sound'], ['(?:le |du )?volume', 'the volume'], ['(?:le |du |un )?(?:titre|texte)', 'the title'], ['(?:les |des )?sous-?titres', 'captions'], ['(?:les )?(?:pauses|silences|blancs)', 'the pauses'], ['(?:au|du|le) debut', 'at the start'], ['(?:a|de) la fin|la fin', 'at the end'],
    ['(?:les |la |le )?premi(?:ere|er)s?', 'the first'], ['(?:les |la |le )?derni(?:ere|er)s?', 'the last'], ['(?:secondes?|secs?|s)', 'seconds'], ['minutes?', 'minutes'], ['carre', 'square'], ['vertical', 'vertical'], ['et', 'and'], ['(?:puis|ensuite)', 'then'], ['mais', 'but'], ['dehors', 'out'], ['(?:le )?reste', 'the rest'], ['horizontal', 'wide'], ['rien', 'anything'], ['tout', 'everything'], ['pas', 'dont'],
    ['(?:de|du|des|depuis)(?: la)?', 'from'], ['apres(?: la)?(?: seconde)?', 'after'], ['avant(?: la)?(?: seconde)?', 'before'], ['jusqu (?:a|au)(?: la)?(?: seconde)?', 'until'], ['(?:a|au)(?: la)?', 'to'], ['entre', 'between'], ['(?:pendant|pour|durant)', 'for'], ['en', 'at'], ['(?:le|la|les|l|un|une|moi|s il (?:te|vous) plait)', ''], ['video|clip', 'video'],
    ['deux', '2'], ['trois', '3'], ['quatre', '4'], ['cinq', '5'], ['six', '6'], ['sept', '7'], ['huit', '8'], ['neuf', '9'], ['dix', '10'], ['douze', '12'], ['quinze', '15'], ['vingt', '20'], ['trente', '30'],
  ] },
  { name: 'German', try: 'schneide die ersten 3 Sekunden weg', rows: [
    ['(?:in )?schwarz-? ?(?:und )?weiss', 'black and white'], ['(?:in )?zeitlupe', 'slow motion'], ['ab (?:sekunde )?(?=\\d)', 'from here on §'], ['alles (?:ausser|bis auf)', 'everything except'], ['das (?:ganze |gesamte )?(?:video|clip)|den (?:ganzen |gesamten )?clip', 'the video'],
    ['(?:mit |in |auf )?(?:die )?doppelte[rn]? (?:geschwindigkeit|tempo)|doppelt so schnell', 'to double speed'], ['(?:mit |in |auf )?(?:die )?halbe[rn]? (?:geschwindigkeit|tempo)|halb so schnell', 'to half speed'], ['(?:die )?musik', 'the music'], ['(?:den |der )?(?:titel|text) (?:weg|raus)', 'remove the title'], ['(?:die )?(?:untertitel) (?:weg|raus)', 'remove captions'], ['(?:die )?(?:musik) (?:weg|raus|aus)', 'remove the music'], ['normale[rn]? geschwindigkeit', 'normal speed'], ['(?:die )?erste halfte', 'the first half'], ['(?:die )?(?:zweite|letzte) halfte', 'the second half'], ['(?:eine )?halbe sekunde', 'half a second'],
    ['schneller', 'faster'], ['langsamer', 'slower'], ['heller', 'brighter'], ['dunkler', 'darker'], ['warmer', 'warmer'], ['kalter', 'colder'], ['lauter', 'louder'], ['leiser', 'quieter'], ['kurzer', 'shorter'], ['mehr kontrast', 'more contrast'], ['(?:ein )?(?:bisschen|wenig)', 'a bit'], ['vollbild', 'fill the screen'],
    ['(?:schneide?|losche?|entferne?) nichts(?: (?:weg|raus|ab))?|nichts (?:schneiden|loschen)', 'dont cut anything'], ['ohne ton', 'no sound'], ['ohne (?:titel|text)', 'no title'], ['ohne untertitel', 'no captions'],
    ['(?:schneide?|schneiden|kurze)', 'cut'], ['(?:entferne?|entfernen|losche?|loschen|nimm)', 'remove'], ['(?:weg|raus|ab|heraus)', 'out'], ['(?:behalte?|behalten|lass)', 'keep'], ['(?:nur|bloss)', 'only'], ['(?:schalte? )?stumm(?:schalten)?(?: schalten)?', 'mute'], ['(?:beschleunige?|beschleunigen)', 'speed up'], ['(?:verlangsame?|verlangsamen)', 'slow down'],
    ['(?:mach|mache) (?:es|das)', 'make it'], ['(?:mach|mache|machen)', 'make'], ['(?:fuge|setze?|schreibe?|hinzufugen)', 'add'], ['hinzu|ein', ''], ['(?:andere|andern)', 'change'], ['friere?', 'freeze'], ['(?:zoome?|zoom)(?: rein)?', 'zoom in'],
    ['aus', 'off'], ['(?:den |der )?ton', 'the sound'], ['(?:die )?lautstarke', 'the volume'], ['(?:den |der |einen )?(?:titel|text)', 'the title'], ['(?:die )?untertitel', 'captions'], ['(?:die )?(?:pausen|stille)', 'the pauses'], ['(?:am|vom|den|der) anfang', 'at the start'], ['(?:am|vom|das) ende', 'at the end'],
    ['(?:die |der |den )?erste[nr]?', 'the first'], ['(?:die |der |den )?letzte[nr]?', 'the last'], ['(?:sekunden?|sek|s)', 'seconds'], ['minuten?', 'minutes'], ['quadratisch', 'square'], ['(?:vertikal|hochkant)', 'vertical'], ['und', 'and'], ['(?:dann|danach)', 'then'], ['aber', 'but'], ['(?:der |den )?rest', 'the rest'], ['quer(?:format)?|horizontal', 'wide'], ['zu(?:m|r)?|ins?', 'to'], ['nichts', 'anything'], ['alles', 'everything'], ['nicht', 'dont'],
    ['(?:von|vom)', 'from'], ['nach(?: sekunde)?', 'after'], ['vor(?: sekunde)?', 'before'], ['bis(?: zu| zur)?(?: sekunde)?', 'until'], ['zwischen', 'between'], ['(?:fur|lang)', 'for'], ['(?:bei|um)', 'at'], ['(?:der|die|das|den|dem|es|einen|eine|mir|bitte)', ''], ['video|clip', 'video'],
    ['zwei', '2'], ['drei', '3'], ['vier', '4'], ['funf', '5'], ['sechs', '6'], ['sieben', '7'], ['acht', '8'], ['neun', '9'], ['zehn', '10'], ['zwolf', '12'], ['funfzehn', '15'], ['zwanzig', '20'], ['dreissig', '30'],
  ] },
];

const plain = (s: string): string => s.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '').replace(/[’'`]/g, ' ');

export type Told = { text: string } | { name: string; unknown: string[]; try: string };
/** The request in English when it was in one of these languages, or null when it wasn’t. `english` says whether a word is one it knows. */
const NAMED = /^(\s*(?:\p{L}+\s+){0,2}?(?:[Tt][ií]tulo|[Tt]itel|[Tt]itre|[Tt]itolo)\s+)(\p{Lu}[^,;“"]*?)(?=\s+(?:por|para|durante|f[üu]r|pendant|per|al?|am|en|im|no|au|à|de|desde|von|ab)\s+(?:\d|(?:el|la|los|las|o|os|die|den|der|le|les|the)?\s*(?:principio|inicio|final|anfang|ende|d[ée]but|fin|in[ií]cio|come[çc]o|fim|Anfang|Ende)\b)|[.!]*$)/u;
export function inEnglish(typed: string, english: (word: string) => boolean): Told | null {
  const quotes: string[] = [];
  // “No, los últimos 3 segundos” changes its mind. That “no” isn’t “don’t”.
  const turn = /^\s*(?:no|nao|não|non|nein)\s*[,.]+\s*(?=\S)/i.exec(typed)?.[0] ?? '';
  // “Título Gran victoria por 2 segundos”: words with a capital after the word for a title are what it says.
  typed = typed.replace(NAMED, (all, head: string, words: string) => (/[“"]/.test(all) ? all : `${head}“${words}”`));
  const open = plain(typed.slice(turn.length).replace(/“[^”]*”|"[^"]*"/g, (q) => ` \u0001${quotes.push(q) - 1}\u0001 `));
  const words = open.split(/[^a-z-]+/).filter(Boolean);
  if (words.filter((w) => !english(w)).length === 0) return null;
  let best: { tongue: Tongue; text: string; unknown: string[]; foreign: number } | null = null;
  for (const tongue of TONGUES) {
    const said: string[] = [];
    let foreign = 0;
    let text = open;
    for (const [from, to] of tongue.rows) {
      text = text.replace(new RegExp(`(?<![a-z0-9\\u0002-])(?:${from})(?![a-z-])`, 'g'), (hit) => {
        foreign += hit.split(/[^a-z]+/).filter((w) => w && !english(w)).length;
        return ` \u0002${said.push(to) - 1}\u0002 `;
      });
    }
    const unknown = text.split(/[^a-z-]+/).filter((w) => /[a-z]/.test(w));
    const fits = foreign - unknown.length;
    if (foreign && (!best || fits > best.foreign - best.unknown.length)) best = { tongue, text: text.replace(/\u0002(\d+)\u0002/g, (_, i) => said[Number(i)]), unknown, foreign };
  }
  if (!best || best.foreign < best.unknown.length || best.foreign < words.filter(english).length / 2) return null;
  if (best.unknown.length) return { name: best.tongue.name, unknown: best.unknown, try: best.tongue.try };
  const text = best.text.replace(/\s+/g, ' ')
    // “Les 3 premières secondes”, “a partir de 5”, “keep only”
    .replace(/\b(?:the )?(\d+(?:[.,]\d+)?) (?:the )?(first|last) seconds\b/g, 'the $2 $1 seconds').replace(/\bfrom here on § (\d[\d:.,]*)(?: seconds)?/g, 'from $1 seconds on')
    // “Deixa preto e branco” leaves it that way, which is making it so.
    .replace(/\bkeep (?=(?:the video )?(?:black and white|square|vertical|(?:a bit )?(?:faster|slower|brighter|darker|warmer|colder|louder|quieter|shorter))\b)/g, 'make it ')
    .replace(/\bthe the\b/g, 'the').replace(/\bto (\d[\d:.,]*(?: seconds)?)(?=\s|$)/g, (all, n: string, at: number, whole: string) => (/\b(?:from|between)\b[^,]*$|\d(?: seconds)? $/.test(whole.slice(0, at)) ? all : `at ${n}`))
    .replace(/\bfrom at the (start|end)\b/g, 'from the $1').replace(/\bkeep only\b|\bonly keep\b/g, 'keep only').replace(/\u0001(\d+)\u0001/g, (_, i) => quotes[Number(i)]).replace(/\s+([,.;])/g, '$1').trim();
  return { text: turn ? `no, ${text}` : text };
}
