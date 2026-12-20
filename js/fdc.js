// Контроллер диска Beta128 (WD1793) — для TR-DOS. Своё описание поведения микросхемы: команды четырёх типов,
// регистр состояния, DRQ/INTRQ. Образ диска — цепочка 256-байтных секторов по 16 на дорожку, как в .trd.
//
// Порты (важен младший байт адреса): $1F — команда/состояние, $3F — дорожка, $5F — сектор, $7F — данные,
// $FF — системный регистр: запись — биты 0–1 дисковод, бит 4 сторона (1 — первая сторона: чётные логические дорожки); чтение — бит 7 INTRQ, бит 6 DRQ.
// TR-DOS делит логическую дорожку T двустороннего диска так: цилиндр = T >> 1 (в регистр дорожки), сторона = T & 1;
// в регистре сектора номер на единицу больше каталогового (1–16).
// Команда выполняется мгновенно: после чтения сектора DRQ поднят, пока не взяты все 256 байтов, затем INTRQ —
// так работают циклы драйвера TR-DOS в ОЗУ (IN H,(C) → IN A,(#FF)).
// Время: диск крутится 300 об/мин, метка оборота — раз в 200 мс (10 кадров) на 2 мс; в покое после команд I типа
// она видна в бите 1 регистра состояния — по смене этого бита TR-DOS ждёт метки перед чтением (3DB5–3DC3).
// Все обращения к портам принимают абсолютное время тактов и длину кадра.

const SEC = 256, SPT = 16, INDEX_PART = 0.01;        // импульс метки — 1 % оборота

export class BetaFdc {
  constructor() {
    this.drives = [null, null, null, null];
    this.reset();
  }
  reset() {
    this.sys = 0xFF;                                     // системный регистр
    this.track = 0; this.sector = 0; this.data = 0;      // регистры WD1793
    this.pos = 0;                                        // позиция головки (цилиндр)
    this.dir = 1;                                        // направление последнего шага
    this.type1 = true; this.force = false;               // вид команды задаёт биты состояния
    this.seekErr = false; this.err = 0;
    this.buf = null; this.idx = 0; this.next = -1; this.off = -1; this.wr = false;
    this.drq = false; this.intrq = false; this.busy = false;
    this.writes = 0;                                     // сколько секторов записано (для отладки)
    this.t = 0; this.t0 = 0;                             // текущее время и начало оборота
  }
  // метка оборота проходит под головкой: раз в 10 кадров, пока в дисководе есть диск
  tick(t, frameT) { if (t < this.t) this.t0 = 0; this.t = t; this.frameT = frameT || this.frameT || 69888; }
  get index() {
    if (!this.cur || !this.frameT) return false;
    const rev = this.frameT * 10;
    return (this.t - this.t0) % rev < rev * INDEX_PART;
  }
  attach(u8, drive = 0) { this.drives[drive] = u8; }
  eject(drive = 0) { this.drives[drive] = null; }
  get image() { return this.drives[0] || null; }
  handles(p) { const lo = p & 0xFF; return lo === 0x1F || lo === 0x3F || lo === 0x5F || lo === 0x7F || lo === 0xFF; }
  // образ в выбранном дисководе или null. Биты 0–1 — прямые линии выбора дисковода: 00 — A, 01 — B; 11 — оба сразу
  // (так TR-DOS стартует: системный регистр после инициализации $FF) — тогда работает A
  get cur() { const d = this.sys & 3; return this.drives[d] || (d === 3 ? this.drives[0] : null) || null; }
  get head() { return (this.sys & 0x10) ? 0 : 1; }

  // двусторонний ли образ: длиннее 80 дорожек — обязательно (цилиндров всего 80), иначе по типу диска в инфо-секторе
  static twoSides(img) {
    if (img.length > 80 * SPT * SEC) return true;
    return img.length >= 9 * SEC && img[8 * SEC + 231] === 0x10 && !!(img[8 * SEC + 227] & 8);
  }
  // смещение сектора в образе или -1; sec1 — регистр сектора (1–16)
  sectorOff(img, cyl, head, sec1) {
    if (sec1 < 1 || sec1 > SPT || cyl > 255) return -1;
    const lt = BetaFdc.twoSides(img) ? cyl * 2 + head : (head ? -1 : cyl);
    const off = (lt * SPT + sec1 - 1) * SEC;
    return off + SEC <= img.length ? off : -1;
  }
  trackOff(img, cyl, head) {
    const lt = BetaFdc.twoSides(img) ? cyl * 2 + head : (head ? -1 : cyl);
    const off = lt * SPT * SEC;
    return off + SEC <= img.length ? off : -1;
  }

  read(p, t, frameT) {
    this.tick(t, frameT);
    switch (p & 0xFF) {
      case 0x1F: return this.status();
      case 0x3F: return this.track;
      case 0x5F: return this.sector;
      case 0x7F: return this.buf ? this.readData() : this.data;   // вне обмена — регистр данных (куда идёт поиск)
      case 0xFF: return (this.sys & 0x3F) | (this.intrq ? 0x80 : 0) | (this.drq ? 0x40 : 0);
    }
    return 0xFF;
  }
  write(p, v, t, frameT) {
    v &= 0xFF;
    this.tick(t, frameT);
    switch (p & 0xFF) {
      case 0x1F: return this.command(v);
      case 0x3F: this.track = v; return;
      case 0x5F: this.sector = v; return;
      case 0x7F: if (this.buf || this.trackWrite) return this.writeData(v); this.data = v; return;
      case 0xFF: this.sys = v; return;
    }
  }

  // состояние: для команд I — ошибка поиска и дорожка 0; после FORCE INTERRUPT бит 3 — готовность; для II/III — ошибки и DRQ
  status() {
    const nr = this.cur ? 0 : 0x80;
    this.intrq = false;                                  // чтение состояния снимает INTRQ
    if (this.force) return nr | 0x08 | (this.pos === 0 ? 0x04 : 0) | (this.drq ? 0x01 : 0);
    // I тип (и покой после него): бит 6 — не защищён, бит 5 — головка прижата, бит 1 — метка оборота
    return this.type1 ? nr | (this.cur ? 0x60 : 0) | (this.seekErr ? 0x10 : 0) | (this.pos === 0 ? 0x04 : 0) | (this.index ? 0x02 : 0)
                      : nr | (this.err & 0x1C) | (this.drq ? 0x02 : 0) | (this.busy ? 0x01 : 0);
  }

  command(c) {
    this.intrq = false; this.drq = false; this.err = 0; this.seekErr = false; this.force = false; this.buf = null; this.wr = false;
    const img = this.cur;
    if (c >= 0xD0 && c < 0xE0) {                         // FORCE INTERRUPT — прервать текущую команду
      this.busy = false; this.force = true; this.type1 = true; this.intrq = true;
      if (this.trackWrite) { this.trackWrite = null; }   // запись дорожки кончается только так
      return;
    }
    if (c < 0x80) {                                      // тип I (WD1793): RESTORE $0x, SEEK $1x, STEP $2x-$3x, STEP-IN $4x-$5x, STEP-OUT $6x-$7x; бит 4 у STEP-семейства — обновить регистр дорожки
      let move = 0;
      if (c < 0x10) this.pos = 0;                        // RESTORE: на дорожку 0
      else if (c < 0x20) this.pos = Math.max(0, Math.min(255, this.data));   // SEEK: цель — регистр данных
      else if (c < 0x40) move = this.dir;                // STEP: в прежнем направлении
      else if (c < 0x60) move = this.dir = 1;            // STEP-IN
      else move = this.dir = -1;                         // STEP-OUT
      if (move) this.pos = Math.max(0, Math.min(255, this.pos + move));
      if (c < 0x20 || (c & 0x10)) this.track = this.pos;   // у STEP-семейства регистр дорожки обновляет бит 4
      this.type1 = true; this.busy = false;
      // «проверенный» поиск (бит 3): головка встала, а такой дорожки в образе нет
      this.seekErr = !!(c & 8) && (!img || this.trackOff(img, this.pos, this.head) < 0);
      if (c & 8) this.data = this.pos;                   // с проверкой в регистре данных — номер прочитанной дорожки
      this.intrq = true;
      return;
    }
    if (!img) {                                          // дисковода с диском нет — команда «не готова»
      this.type1 = false; this.err = 0x10; this.intrq = true; this.busy = false;
      return;
    }
    if (c < 0xC0) {                                      // тип II: чтение (0x8x) и запись (0xAx) сектора, бит 3 — цепочка
      const off = this.sectorOff(img, this.pos, this.head, this.sector);
      this.type1 = false;
      if (off < 0) { this.err = 0x10; this.intrq = true; return; }   // RNF: сектор не найден
      this.off = off; this.wr = c >= 0xA0;
      this.next = (c & 8) ? this.sectorOff(img, this.pos, this.head, this.sector + 1) : -1;
      if (this.wr) this.buf = new Uint8Array(SEC); else this.buf = img.subarray(off, off + SEC);
      this.idx = 0; this.drq = true;
      return;
    }
    if (c < 0xE0) {                                      // READ TRACK: вся дорожка подряд (16 секторов)
      const off = this.trackOff(img, this.pos, this.head);
      this.type1 = false;
      if (off < 0) { this.err = 0x10; this.intrq = true; return; }
      this.start(img.subarray(off, off + SPT * SEC));
      return;
    }
    if (c < 0xF0) {                                      // READ ADDRESS: дорожка, сторона, сектор, длина (256 байт = 01), КС
      this.type1 = false; this.start(Uint8Array.from([this.pos, this.head, this.sector, 1, 0, 0]));
      return;
    }
    // WRITE TRACK (форматирование): байты принимаются, дорожка не форматируется — образ уже размечен
    this.type1 = false; this.trackWrite = { n: 0 }; this.drq = true;
  }
  start(buf) { this.buf = buf; this.idx = 0; this.next = -1; this.drq = true; }

  readData() {
    if (!this.buf) return 0xFF;
    const v = this.buf[this.idx++];
    if (this.idx >= this.buf.length) this.endOfData();
    return v;
  }
  writeData(v) {
    if (this.trackWrite) { this.trackWrite.n++; return; }   // форматирование: считать байты и забыть
    if (!this.buf || this.wr === false || this.idx >= this.buf.length) return;
    this.buf[this.idx++] = v;
    if (this.idx >= this.buf.length) {
      const img = this.cur;
      if (img && this.off >= 0 && this.off + SEC <= img.length) { img.set(this.buf, this.off); this.writes++; }
      this.endOfData();
    }
  }
  endOfData() {
    const img = this.cur;
    if (this.next >= 0 && img && this.next + SEC <= img.length) {   // цепочка: следующий сектор
      this.off = this.next; this.sector = (this.sector & 0xFF) + 1;
      this.next = this.sectorOff(img, this.pos, this.head, this.sector + 1);
      this.buf = this.wr ? new Uint8Array(SEC) : img.subarray(this.off, this.off + SEC);
      this.idx = 0; this.drq = true;
      return;
    }
    this.buf = null; this.idx = 0; this.drq = false; this.intrq = true;
  }
}
