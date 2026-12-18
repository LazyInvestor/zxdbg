// Общие константы машины и отладчика (используются в worker и в UI).
export const FRAME_T = 69888;              // тактов Z80 в кадре (50 Гц)
export const PAGE = 0x4000;                // размер страницы/банка 16K
export const PAGE_SHIFT = 14;
export const ROM0 = 8, ROM1 = 9;           // физические страницы ROM в общем массиве памяти
export const NPAGES = 10;                  // 0..7 RAM, 8 ROM0, 9 ROM1
export const PHYS_RAM = 8 * PAGE;          // 128K RAM
export const LINE_T = 224;                 // тактов на строку развертки
export const LINES = FRAME_T / LINE_T;     // 312 строк
export const INT_WINDOW = 32;              // /INT активен первые 32 такта кадра
export const W = 320, H = 240;             // изображение: 256x192 + рамка 32 слева/справа, 24 сверху/снизу
export const DISP_X = 32, DISP_Y = 24;     // позиция экрана в изображении
export const DISP_FIRST_LINE = 64;         // первая строка бумаги (счёт от начала кадра)
export const DISP_FIRST_T = DISP_FIRST_LINE * LINE_T + 48;   // первые пиксели: 14336
export const SR = 44100;                   // частота аудио
export const SPF = 882;                    // сэмплов на кадр (50 Гц)
export const SCREEN_PAGES = [5, 7];        // экран: банк 5 или 7 (бит 3 порта 7FFD)
