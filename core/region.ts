/**
 * Which country the sample data is written for. It is read from the visitor's time
 * zone, then their language, so no address or location is sent to anyone. A choice
 * made in the picker wins. In Node it is REGION from the environment, or US.
 */
const DEFAULT = 'US';

/** Symbol, decimals, and how much larger sample prices are than in dollars, euros or pounds. Round sizes, not exchange rates. */
const MONEY: Record<string, [symbol: string, digits: number, scale: number]> = {
  EUR: ['€', 2, 1],
  AED: ['AED ', 2, 4],
  AFN: ['AFN ', 2, 50],
  XCD: ['XCD ', 2, 3],
  ALL: ['ALL ', 2, 100],
  AMD: ['AMD ', 2, 400],
  AOA: ['AOA ', 2, 1000],
  ARS: ['ARS ', 2, 1000],
  USD: ['$', 2, 1],
  AUD: ['A$', 2, 1],
  AWG: ['AWG ', 2, 2],
  AZN: ['AZN ', 2, 2],
  BAM: ['BAM ', 2, 2],
  BBD: ['BBD ', 2, 2],
  BDT: ['৳', 2, 100],
  XOF: ['XOF ', 0, 600],
  BHD: ['BHD ', 3, 1],
  BIF: ['BIF ', 0, 3000],
  BMD: ['BMD ', 2, 1],
  BND: ['BND ', 2, 1],
  BOB: ['BOB ', 2, 5],
  BRL: ['R$', 2, 5],
  BSD: ['BSD ', 2, 1],
  BTN: ['BTN ', 2, 100],
  BWP: ['BWP ', 2, 10],
  BYN: ['BYN ', 2, 3],
  BZD: ['BZD ', 2, 2],
  CAD: ['C$', 2, 1],
  CDF: ['CDF ', 2, 2000],
  XAF: ['XAF ', 0, 600],
  CHF: ['CHF ', 2, 1],
  NZD: ['NZ$', 2, 1],
  CLP: ['CLP ', 0, 1000],
  CNY: ['CN¥', 2, 5],
  COP: ['COP ', 2, 4000],
  CRC: ['CRC ', 2, 500],
  CUP: ['CUP ', 2, 20],
  CVE: ['CVE ', 2, 100],
  XCG: ['XCG ', 2, 2],
  CZK: ['CZK ', 2, 20],
  DJF: ['DJF ', 0, 200],
  DKK: ['DKK ', 2, 10],
  DOP: ['DOP ', 2, 60],
  DZD: ['DZD ', 2, 100],
  EGP: ['EGP ', 2, 50],
  MAD: ['MAD ', 2, 10],
  ERN: ['ERN ', 2, 15],
  ETB: ['ETB ', 2, 100],
  FJD: ['FJD ', 2, 2],
  FKP: ['FKP ', 2, 1],
  GBP: ['£', 2, 1],
  GEL: ['GEL ', 2, 3],
  GHS: ['GH₵', 2, 10],
  GIP: ['GIP ', 2, 1],
  GMD: ['GMD ', 2, 50],
  GNF: ['GNF ', 0, 10000],
  GTQ: ['GTQ ', 2, 10],
  GYD: ['GYD ', 2, 200],
  HKD: ['HK$', 2, 10],
  HNL: ['HNL ', 2, 25],
  HTG: ['HTG ', 2, 100],
  HUF: ['HUF ', 2, 400],
  IDR: ['Rp ', 2, 15000],
  ILS: ['₪', 2, 4],
  INR: ['₹', 2, 100],
  IQD: ['IQD ', 3, 1000],
  IRR: ['IRR ', 2, 50000],
  ISK: ['ISK ', 0, 100],
  JMD: ['JMD ', 2, 100],
  JOD: ['JOD ', 3, 1],
  JPY: ['¥', 0, 100],
  KES: ['KSh ', 2, 100],
  KGS: ['KGS ', 2, 100],
  KHR: ['KHR ', 2, 4000],
  KMF: ['KMF ', 0, 400],
  KPW: ['KPW ', 2, 1000],
  KRW: ['₩', 0, 1000],
  KWD: ['KD ', 3, 1],
  KYD: ['KYD ', 2, 1],
  KZT: ['₸', 2, 500],
  LAK: ['LAK ', 2, 20000],
  LBP: ['LBP ', 2, 100000],
  LKR: ['LKR ', 2, 300],
  LRD: ['LRD ', 2, 200],
  LSL: ['LSL ', 2, 20],
  LYD: ['LYD ', 3, 5],
  MDL: ['MDL ', 2, 20],
  MGA: ['MGA ', 2, 5000],
  MKD: ['MKD ', 2, 50],
  MMK: ['MMK ', 2, 2000],
  MNT: ['MNT ', 2, 3000],
  MOP: ['MOP ', 2, 10],
  MRU: ['MRU ', 2, 40],
  MUR: ['MUR ', 2, 50],
  MVR: ['MVR ', 2, 15],
  MWK: ['MWK ', 2, 2000],
  MXN: ['MX$', 2, 20],
  MYR: ['RM ', 2, 4],
  MZN: ['MZN ', 2, 50],
  NAD: ['NAD ', 2, 20],
  XPF: ['XPF ', 0, 100],
  NGN: ['₦', 2, 1000],
  NIO: ['NIO ', 2, 40],
  NOK: ['NOK ', 2, 10],
  NPR: ['NPR ', 2, 100],
  OMR: ['OMR ', 3, 1],
  PAB: ['PAB ', 2, 1],
  PEN: ['PEN ', 2, 4],
  PGK: ['PGK ', 2, 4],
  PHP: ['₱', 2, 50],
  PKR: ['PKR ', 2, 200],
  PLN: ['PLN ', 2, 4],
  PYG: ['PYG ', 0, 7000],
  QAR: ['QAR ', 2, 4],
  RON: ['RON ', 2, 5],
  RSD: ['RSD ', 2, 100],
  RUB: ['₽', 2, 100],
  RWF: ['RWF ', 0, 1000],
  SAR: ['SAR ', 2, 4],
  SBD: ['SBD ', 2, 10],
  SCR: ['SCR ', 2, 15],
  SDG: ['SDG ', 2, 500],
  SEK: ['SEK ', 2, 10],
  SGD: ['S$', 2, 1],
  SHP: ['SHP ', 2, 1],
  SLE: ['SLE ', 2, 20],
  SOS: ['SOS ', 2, 500],
  SRD: ['SRD ', 2, 40],
  SSP: ['SSP ', 2, 5000],
  STN: ['STN ', 2, 20],
  SYP: ['SYP ', 2, 10000],
  SZL: ['SZL ', 2, 20],
  THB: ['฿', 2, 30],
  TJS: ['TJS ', 2, 10],
  TMT: ['TMT ', 2, 4],
  TND: ['TND ', 3, 3],
  TOP: ['TOP ', 2, 2],
  TRY: ['₺', 2, 40],
  TTD: ['TTD ', 2, 7],
  TWD: ['TWD ', 2, 30],
  TZS: ['TZS ', 2, 2500],
  UAH: ['₴', 2, 40],
  UGX: ['UGX ', 0, 4000],
  UYU: ['UYU ', 2, 40],
  UZS: ['UZS ', 2, 10000],
  VES: ['VES ', 2, 200],
  VND: ['₫', 0, 25000],
  VUV: ['VUV ', 0, 100],
  WST: ['WST ', 2, 3],
  YER: ['YER ', 2, 500],
  ZAR: ['R', 2, 20],
  ZMW: ['ZMW ', 2, 25],
};

/** Code, name, currency and time zones, from the browser's own country data. */
const TABLE = `
AF|Afghanistan|AFN|Asia/Kabul
AX|Åland Islands|EUR|Europe/Mariehamn
AL|Albania|ALL|Europe/Tirane
DZ|Algeria|DZD|Africa/Algiers
AS|American Samoa|USD|Pacific/Pago_Pago
AD|Andorra|EUR|Europe/Andorra
AO|Angola|AOA|Africa/Luanda
AI|Anguilla|XCD|America/Anguilla
AG|Antigua & Barbuda|XCD|America/Antigua
AR|Argentina|ARS|America/Argentina/Buenos_Aires,America/Argentina/La_Rioja,America/Argentina/Rio_Gallegos,America/Argentina/Salta,America/Argentina/San_Juan,America/Argentina/San_Luis,America/Argentina/Tucuman,America/Argentina/Ushuaia,America/Buenos_Aires,America/Catamarca,America/Argentina/Catamarca,America/Cordoba,America/Argentina/Cordoba,America/Jujuy,America/Argentina/Jujuy,America/Mendoza,America/Argentina/Mendoza
AM|Armenia|AMD|Asia/Yerevan
AW|Aruba|AWG|America/Aruba
AU|Australia|AUD|Australia/Sydney,Antarctica/Macquarie,Australia/Adelaide,Australia/Brisbane,Australia/Broken_Hill,Australia/Darwin,Australia/Eucla,Australia/Hobart,Australia/Lindeman,Australia/Lord_Howe,Australia/Melbourne,Australia/Perth
AT|Austria|EUR|Europe/Vienna
AZ|Azerbaijan|AZN|Asia/Baku
BS|Bahamas|BSD|America/Nassau
BH|Bahrain|BHD|Asia/Bahrain
BD|Bangladesh|BDT|Asia/Dhaka
BB|Barbados|BBD|America/Barbados
BY|Belarus|BYN|Europe/Minsk
BE|Belgium|EUR|Europe/Brussels
BZ|Belize|BZD|America/Belize
BJ|Benin|XOF|Africa/Porto-Novo
BM|Bermuda|BMD|Atlantic/Bermuda
BT|Bhutan|BTN|Asia/Thimphu
BO|Bolivia|BOB|America/La_Paz
BA|Bosnia & Herzegovina|BAM|Europe/Sarajevo
BW|Botswana|BWP|Africa/Gaborone
BR|Brazil|BRL|America/Sao_Paulo,America/Araguaina,America/Bahia,America/Belem,America/Boa_Vista,America/Campo_Grande,America/Cuiaba,America/Eirunepe,America/Fortaleza,America/Maceio,America/Manaus,America/Noronha,America/Porto_Velho,America/Recife,America/Rio_Branco,America/Santarem
IO|British Indian Ocean Territory|USD|Indian/Chagos
VG|British Virgin Islands|USD|America/Tortola
BN|Brunei|BND|Asia/Brunei
BG|Bulgaria|EUR|Europe/Sofia
BF|Burkina Faso|XOF|Africa/Ouagadougou
BI|Burundi|BIF|Africa/Bujumbura
KH|Cambodia|KHR|Asia/Phnom_Penh
CM|Cameroon|XAF|Africa/Douala
CA|Canada|CAD|America/Toronto,America/Blanc-Sablon,America/Cambridge_Bay,America/Coral_Harbour,America/Atikokan,America/Creston,America/Dawson,America/Dawson_Creek,America/Edmonton,America/Fort_Nelson,America/Glace_Bay,America/Goose_Bay,America/Halifax,America/Inuvik,America/Iqaluit,America/Moncton,America/Rankin_Inlet,America/Regina,America/Resolute,America/St_Johns,America/Swift_Current,America/Vancouver,America/Whitehorse,America/Winnipeg
CV|Cape Verde|CVE|Atlantic/Cape_Verde
BQ|Caribbean Netherlands|USD|America/Kralendijk
KY|Cayman Islands|KYD|America/Cayman
CF|Central African Republic|XAF|Africa/Bangui
TD|Chad|XAF|Africa/Ndjamena
CL|Chile|CLP|America/Santiago,America/Coyhaique,America/Punta_Arenas,Pacific/Easter
CN|China|CNY|Asia/Shanghai,Asia/Urumqi
CX|Christmas Island|AUD|Indian/Christmas
CC|Cocos Islands|AUD|Indian/Cocos
CO|Colombia|COP|America/Bogota
KM|Comoros|KMF|Indian/Comoro
CG|Congo|XAF|Africa/Brazzaville
CK|Cook Islands|NZD|Pacific/Rarotonga
CR|Costa Rica|CRC|America/Costa_Rica
CI|Côte d'Ivoire|XOF|Africa/Abidjan
HR|Croatia|EUR|Europe/Zagreb
CU|Cuba|CUP|America/Havana
CW|Curaçao|XCG|America/Curacao
CY|Cyprus|EUR|Asia/Nicosia,Asia/Famagusta
CZ|Czechia|CZK|Europe/Prague
DK|Denmark|DKK|Europe/Copenhagen
DJ|Djibouti|DJF|Africa/Djibouti
DM|Dominica|XCD|America/Dominica
DO|Dominican Republic|DOP|America/Santo_Domingo
CD|DR Congo|CDF|Africa/Kinshasa,Africa/Lubumbashi
EC|Ecuador|USD|America/Guayaquil,Pacific/Galapagos
EG|Egypt|EGP|Africa/Cairo
SV|El Salvador|USD|America/El_Salvador
GQ|Equatorial Guinea|XAF|Africa/Malabo
ER|Eritrea|ERN|Africa/Asmara,Africa/Asmera
EE|Estonia|EUR|Europe/Tallinn
SZ|Eswatini|SZL|Africa/Mbabane
ET|Ethiopia|ETB|Africa/Addis_Ababa
FK|Falkland Islands|FKP|Atlantic/Stanley
FO|Faroe Islands|DKK|Atlantic/Faroe,Atlantic/Faeroe
FJ|Fiji|FJD|Pacific/Fiji
FI|Finland|EUR|Europe/Helsinki
FR|France|EUR|Europe/Paris
GF|French Guiana|EUR|America/Cayenne
PF|French Polynesia|XPF|Pacific/Tahiti,Pacific/Gambier,Pacific/Marquesas
GA|Gabon|XAF|Africa/Libreville
GM|Gambia|GMD|Africa/Banjul
GE|Georgia|GEL|Asia/Tbilisi
DE|Germany|EUR|Europe/Berlin,Europe/Busingen
GH|Ghana|GHS|Africa/Accra
GI|Gibraltar|GIP|Europe/Gibraltar
GR|Greece|EUR|Europe/Athens
GL|Greenland|DKK|America/Nuuk,America/Danmarkshavn,America/Godthab,America/Scoresbysund,America/Thule
GD|Grenada|XCD|America/Grenada
GP|Guadeloupe|EUR|America/Guadeloupe
GU|Guam|USD|Pacific/Guam
GT|Guatemala|GTQ|America/Guatemala
GG|Guernsey|GBP|Europe/Guernsey
GN|Guinea|GNF|Africa/Conakry
GW|Guinea-Bissau|XOF|Africa/Bissau
GY|Guyana|GYD|America/Guyana
HT|Haiti|HTG|America/Port-au-Prince
HN|Honduras|HNL|America/Tegucigalpa
HK|Hong Kong|HKD|Asia/Hong_Kong
HU|Hungary|HUF|Europe/Budapest
IS|Iceland|ISK|Atlantic/Reykjavik
IN|India|INR|Asia/Kolkata,Asia/Calcutta
ID|Indonesia|IDR|Asia/Jakarta,Asia/Jayapura,Asia/Makassar,Asia/Pontianak
IR|Iran|IRR|Asia/Tehran
IQ|Iraq|IQD|Asia/Baghdad
IE|Ireland|EUR|Europe/Dublin
IM|Isle of Man|GBP|Europe/Isle_of_Man
IL|Israel|ILS|Asia/Jerusalem
IT|Italy|EUR|Europe/Rome
JM|Jamaica|JMD|America/Jamaica
JP|Japan|JPY|Asia/Tokyo
JE|Jersey|GBP|Europe/Jersey
JO|Jordan|JOD|Asia/Amman
KZ|Kazakhstan|KZT|Asia/Almaty,Asia/Aqtau,Asia/Aqtobe,Asia/Atyrau,Asia/Oral,Asia/Qostanay,Asia/Qyzylorda
KE|Kenya|KES|Africa/Nairobi
KI|Kiribati|AUD|Pacific/Tarawa,Pacific/Enderbury,Pacific/Kanton,Pacific/Kiritimati
XK|Kosovo|EUR|
KW|Kuwait|KWD|Asia/Kuwait
KG|Kyrgyzstan|KGS|Asia/Bishkek
LA|Laos|LAK|Asia/Vientiane
LV|Latvia|EUR|Europe/Riga
LB|Lebanon|LBP|Asia/Beirut
LS|Lesotho|LSL|Africa/Maseru
LR|Liberia|LRD|Africa/Monrovia
LY|Libya|LYD|Africa/Tripoli
LI|Liechtenstein|CHF|Europe/Vaduz
LT|Lithuania|EUR|Europe/Vilnius
LU|Luxembourg|EUR|Europe/Luxembourg
MO|Macao|MOP|Asia/Macau,Asia/Macao
MG|Madagascar|MGA|Indian/Antananarivo
MW|Malawi|MWK|Africa/Blantyre
MY|Malaysia|MYR|Asia/Kuala_Lumpur,Asia/Kuching
MV|Maldives|MVR|Indian/Maldives
ML|Mali|XOF|Africa/Bamako
MT|Malta|EUR|Europe/Malta
MH|Marshall Islands|USD|Pacific/Majuro,Pacific/Kwajalein
MQ|Martinique|EUR|America/Martinique
MR|Mauritania|MRU|Africa/Nouakchott
MU|Mauritius|MUR|Indian/Mauritius
YT|Mayotte|EUR|Indian/Mayotte
MX|Mexico|MXN|America/Mexico_City,America/Bahia_Banderas,America/Cancun,America/Chihuahua,America/Ciudad_Juarez,America/Hermosillo,America/Matamoros,America/Mazatlan,America/Merida,America/Monterrey,America/Ojinaga,America/Tijuana
FM|Micronesia|USD|Pacific/Pohnpei,Pacific/Kosrae,Pacific/Ponape,Pacific/Truk,Pacific/Chuuk
MD|Moldova|MDL|Europe/Chisinau
MC|Monaco|EUR|Europe/Monaco
MN|Mongolia|MNT|Asia/Ulaanbaatar,Asia/Hovd
ME|Montenegro|EUR|Europe/Podgorica
MS|Montserrat|XCD|America/Montserrat
MA|Morocco|MAD|Africa/Casablanca
MZ|Mozambique|MZN|Africa/Maputo
MM|Myanmar|MMK|Asia/Yangon,Asia/Rangoon
NA|Namibia|NAD|Africa/Windhoek
NR|Nauru|AUD|Pacific/Nauru
NP|Nepal|NPR|Asia/Kathmandu,Asia/Katmandu
NL|Netherlands|EUR|Europe/Amsterdam
NC|New Caledonia|XPF|Pacific/Noumea
NZ|New Zealand|NZD|Pacific/Auckland,Pacific/Chatham
NI|Nicaragua|NIO|America/Managua
NE|Niger|XOF|Africa/Niamey
NG|Nigeria|NGN|Africa/Lagos
NU|Niue|NZD|Pacific/Niue
NF|Norfolk Island|AUD|Pacific/Norfolk
KP|North Korea|KPW|Asia/Pyongyang
MK|North Macedonia|MKD|Europe/Skopje
MP|Northern Mariana Islands|USD|Pacific/Saipan
NO|Norway|NOK|Europe/Oslo
OM|Oman|OMR|Asia/Muscat
PK|Pakistan|PKR|Asia/Karachi
PW|Palau|USD|Pacific/Palau
PS|Palestinian Territories|ILS|Asia/Gaza,Asia/Hebron
PA|Panama|PAB|America/Panama
PG|Papua New Guinea|PGK|Pacific/Port_Moresby,Pacific/Bougainville
PY|Paraguay|PYG|America/Asuncion
PE|Peru|PEN|America/Lima
PH|Philippines|PHP|Asia/Manila
PN|Pitcairn Islands|NZD|Pacific/Pitcairn
PL|Poland|PLN|Europe/Warsaw
PT|Portugal|EUR|Europe/Lisbon,Atlantic/Azores,Atlantic/Madeira
PR|Puerto Rico|USD|America/Puerto_Rico
QA|Qatar|QAR|Asia/Qatar
RE|Réunion|EUR|Indian/Reunion
RO|Romania|RON|Europe/Bucharest
RU|Russia|RUB|Europe/Moscow,Asia/Anadyr,Asia/Barnaul,Asia/Chita,Asia/Irkutsk,Asia/Kamchatka,Asia/Khandyga,Asia/Krasnoyarsk,Asia/Magadan,Asia/Novokuznetsk,Asia/Novosibirsk,Asia/Omsk,Asia/Sakhalin,Asia/Srednekolymsk,Asia/Tomsk,Asia/Ust-Nera,Asia/Vladivostok,Asia/Yakutsk,Asia/Yekaterinburg,Europe/Astrakhan,Europe/Kaliningrad,Europe/Kirov,Europe/Samara,Europe/Saratov,Europe/Ulyanovsk,Europe/Volgograd
RW|Rwanda|RWF|Africa/Kigali
WS|Samoa|WST|Pacific/Apia
SM|San Marino|EUR|Europe/San_Marino
ST|São Tomé & Príncipe|STN|Africa/Sao_Tome
SA|Saudi Arabia|SAR|Asia/Riyadh
SN|Senegal|XOF|Africa/Dakar
RS|Serbia|RSD|Europe/Belgrade
SC|Seychelles|SCR|Indian/Mahe
SL|Sierra Leone|SLE|Africa/Freetown
SG|Singapore|SGD|Asia/Singapore
SX|Sint Maarten|XCG|America/Lower_Princes
SK|Slovakia|EUR|Europe/Bratislava
SI|Slovenia|EUR|Europe/Ljubljana
SB|Solomon Islands|SBD|Pacific/Guadalcanal
SO|Somalia|SOS|Africa/Mogadishu
ZA|South Africa|ZAR|Africa/Johannesburg
KR|South Korea|KRW|Asia/Seoul
SS|South Sudan|SSP|Africa/Juba
ES|Spain|EUR|Europe/Madrid,Africa/Ceuta,Atlantic/Canary
LK|Sri Lanka|LKR|Asia/Colombo
BL|St. Barthélemy|EUR|America/St_Barthelemy
SH|St. Helena|SHP|Atlantic/St_Helena
KN|St. Kitts & Nevis|XCD|America/St_Kitts
LC|St. Lucia|XCD|America/St_Lucia
MF|St. Martin|EUR|America/Marigot
PM|St. Pierre & Miquelon|EUR|America/Miquelon
VC|St. Vincent & Grenadines|XCD|America/St_Vincent
SD|Sudan|SDG|Africa/Khartoum
SR|Suriname|SRD|America/Paramaribo
SJ|Svalbard & Jan Mayen|NOK|Arctic/Longyearbyen
SE|Sweden|SEK|Europe/Stockholm
CH|Switzerland|CHF|Europe/Zurich
SY|Syria|SYP|Asia/Damascus
TW|Taiwan|TWD|Asia/Taipei
TJ|Tajikistan|TJS|Asia/Dushanbe
TZ|Tanzania|TZS|Africa/Dar_es_Salaam
TH|Thailand|THB|Asia/Bangkok
TL|Timor-Leste|USD|Asia/Dili
TG|Togo|XOF|Africa/Lome
TK|Tokelau|NZD|Pacific/Fakaofo
TO|Tonga|TOP|Pacific/Tongatapu
TT|Trinidad & Tobago|TTD|America/Port_of_Spain
TN|Tunisia|TND|Africa/Tunis
TR|Türkiye|TRY|Europe/Istanbul
TM|Turkmenistan|TMT|Asia/Ashgabat
TC|Turks & Caicos Islands|USD|America/Grand_Turk
TV|Tuvalu|AUD|Pacific/Funafuti
VI|U.S. Virgin Islands|USD|America/St_Thomas
UG|Uganda|UGX|Africa/Kampala
UA|Ukraine|UAH|Europe/Kyiv,Europe/Kiev,Europe/Simferopol
AE|United Arab Emirates|AED|Asia/Dubai
GB|United Kingdom|GBP|Europe/London
US|United States|USD|America/New_York,America/Adak,America/Anchorage,America/Boise,America/Chicago,America/Denver,America/Detroit,America/Indiana/Knox,America/Indiana/Marengo,America/Indiana/Petersburg,America/Indiana/Tell_City,America/Indiana/Vevay,America/Indiana/Vincennes,America/Indiana/Winamac,America/Indianapolis,America/Indiana/Indianapolis,America/Juneau,America/Kentucky/Monticello,America/Los_Angeles,America/Louisville,America/Kentucky/Louisville,America/Menominee,America/Metlakatla,America/Nome,America/North_Dakota/Beulah,America/North_Dakota/Center,America/North_Dakota/New_Salem,America/Phoenix,America/Sitka,America/Yakutat,Pacific/Honolulu
UY|Uruguay|UYU|America/Montevideo
UZ|Uzbekistan|UZS|Asia/Tashkent,Asia/Samarkand
VU|Vanuatu|VUV|Pacific/Efate
VA|Vatican City|EUR|Europe/Vatican
VE|Venezuela|VES|America/Caracas
VN|Vietnam|VND|Asia/Ho_Chi_Minh,Asia/Saigon
WF|Wallis & Futuna|XPF|Pacific/Wallis
EH|Western Sahara|MAD|Africa/El_Aaiun
YE|Yemen|YER|Asia/Aden
ZM|Zambia|ZMW|Africa/Lusaka
ZW|Zimbabwe|USD|Africa/Harare
`;

export interface Region {
  code: string;
  name: string;
  currency: string;
  symbol: string;
  digits: number;
  scale: number;
  /** The city its time zone is named after. */
  city: string;
  /** English number and date style for the country. */
  locale: string;
}
const rows = TABLE.trim().split('\n').map((l) => l.split('|') as [string, string, string, string]);
export const regions: Region[] = rows.map(([code, name, currency, zones]) => {
  const [symbol, digits, scale] = MONEY[currency]!;
  return { code, name, currency, symbol, digits, scale, city: zones.split(',')[0]!.split('/').at(-1)!.replaceAll('_', ' '), locale: code === 'US' || code === 'IN' ? `en-${code}` : 'en-GB' };
});

const KEY = 'region';
const known = (code: string | null | undefined): string | undefined => rows.find((r) => r[0] === code)?.[0];

interface Host {
  document?: unknown;
  WorkerGlobalScope?: unknown;
  name?: string;
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  navigator?: { language?: string };
  location?: { search: string; pathname: string; replace(to: string): void; reload(): void };
  process?: { env: Record<string, string | undefined> };
}
const host = globalThis as unknown as Host;

function fromClock(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const byZone = rows.find((r) => r[3].split(',').includes(zone))?.[0];
  if (byZone) return byZone;
  // A zone that names no country, such as UTC, says nothing, so ask the language.
  const byLanguage = !zone || /^(UTC|GMT|Etc\/)/.test(zone) ? known(/-([A-Z]{2})\b/.exec(host.navigator?.language ?? '')?.[1]) : undefined;
  return byLanguage ?? 'US';
}
function find(): string {
  if (host.WorkerGlobalScope) return known(host.name?.split('|')[1]) ?? fromClock();
  if (!host.document) return known(host.process?.env['REGION']) ?? DEFAULT;
  // Pages served by the Node server show the server's data, so they use its region.
  if ((import.meta as { env?: { MODE?: string } }).env?.MODE === 'server') return DEFAULT;
  try {
    const picked = known(/[?&]r=([A-Z]{2})\b/.exec(host.location?.search ?? '')?.[1]) ?? known(host.localStorage?.getItem(KEY));
    if (picked) return picked;
  } catch {
    /* storage is off */
  }
  return fromClock();
}

const code = find();
export const region: Region = regions.find((r) => r.code === code)!;
export const isDefault = region.code === DEFAULT;
/** Names saved data and workers, so each country keeps its own copy. */
export const nameFor = (base: string): string => (isDefault ? base : `${base}-${region.code}`);
export const workerName = (base: string): string => `${base}|${region.code}`;

export function chooseRegion(next: string): void {
  try {
    host.localStorage?.setItem(KEY, next);
  } catch {
    /* storage is off */
  }
  const at = host.location;
  if (at?.search) at.replace(at.pathname);
  else at?.reload();
}
