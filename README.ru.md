<div align="center">

# FocusVeil

**macOS-приложение для фокусировки: отслеживание использования, сессии Pomodoro, оверлеи veil/block и фоновый звук**


</div>

Нативное macOS-приложение, которое отслеживает использование активных приложений, мониторит домены в браузере, запускает сессии фокусировки в стиле Pomodoro с правилами `block`/`veil`/`allow`, накладывает серый veil или полную блокировку на отвлекающие окна и генерирует процедурные фоновые и lofi-звуковые пейзажи. UI в стиле Catppuccin Mocha с glassmorphism-панелями и лавандовым акцентом.

## ■ Возможности

- ❖ **Отслеживание использования приложений** — нативное обнаружение через AppKit с `NSWorkspace` и дискретизацией верхнего окна через Quartz, с категоризацией на deep / neutral / distracting
- ❖ **Отслеживание доменов браузера** — распакованное расширение передаёт имена хостов активных вкладок из браузеров на базе Chromium (Chrome, Arc, Edge, Opera) в настольное приложение
- ❖ **Сессии фокусировки** — Pomodoro-таймер с настройками работы / перерыва / раундов для каждого профиля и режимами правил `block`, `veil` и `allow` для фаз работы и перерыва
- ❖ **Профили фокусировки** — пресеты Deep Work / Study / Personal, каждый привязан к опциональному имени Apple Focus и инициализирован правилами по умолчанию
- ❖ **Apple Focus Filter** — расширение Swift App Intents включает профиль FocusVeil при активации macOS Focus, с обменом данными через App Group
- ❖ **Оверлеи veil / block** — всегда-поверх-остальных прозрачные окна, управляемые отдельным вспомогательным демоном overlay, с синхронизацией геометрии каждого окна
- ❖ **Фоновый + lofi звук** — процедурные многослойные звуковые пейзажи (движок Web Audio, зависимость Tone.js) с управлением интенсивностью, движением и отдельными слоями
- ❖ **Аналитика использования** — сводки по дням / неделям / месяцам / годам, почасовые и временные графики, а также цветовые метки для приложений
- ❖ **Хранение в SQLite** — использование, профили фокусировки, правила, сессии, активность браузера и метки хранятся локально
- ❖ **Управление разрешениями** — текущий статус и точки входа для Accessibility, Screen Recording и Automation

## ■ Стек

<div align="center">

| Компонент | Технология |
|-----------|-----------|
| Runtime | Tauri 2 (Rust, `macos-private-api`) |
| Frontend | React 18 + TypeScript + Vite 5 |
| Native APIs | AppKit (`objc2-app-kit`), Quartz / Core Graphics, Application Services (Accessibility) |
| Database | rusqlite 0.32 (bundled SQLite, WAL) |
| Browser bridge | localhost HTTP server on `127.0.0.1:17654` |
| Extension | MV3 service worker (unpacked, in `browser-extension/`) |
| Focus Filter | Swift App Intents extension (`SetFocusFilterIntent`) |
| Sound | Web Audio API engine + Tone.js |
| Icons | lucide-react |
| Styling | Catppuccin Mocha, lavender accent, glassmorphism |
| Fonts | Montserrat Alternates |

</div>

## ■ Как это работает

```
1. AppKit NSWorkspace определяет активное приложение на переднем плане; дискретизация
   верхнего окна через Quartz дополняет данные внешними метаданными окна
   (требуется разрешение Screen Recording).
2. Расширение браузера MV3 опрашивает активную вкладку http/https каждые 15 с и
   отправляет имя хоста в настольное приложение через мост на 127.0.0.1:17654.
3. Во время сессии фокусировки Pomodoro-таймер применяет правила block/veil/allow
   из профиля к каждому отслеживаемому приложению и домену в фазах работы и перерыва.
4. Отдельный вспомогательный демон overlay отрисовывает всегда-поверх-остальных
   прозрачные окна (серый veil или полная блокировка) с синхронизацией геометрии
   поверх отвлекающих приложений.
5. События использования, история сессий, профили и правила сохраняются локально в
   SQLite (режим WAL) для аналитики по дням/неделям/месяцам/годам и временных графиков.
6. Расширение Swift App Intents интегрируется с macOS Focus: при активации системного
   Focus оно устанавливает соответствующий профиль FocusVeil через общий App Group.
```

## ■ Скриншоты

<div align="center">

![Screenshot](screenshots/main.png)

*Главное окно приложения с сессией фокусировки и отслеживанием использования*

</div>

## ■ Использование

```bash
# Установка зависимостей
npm install

# Разработка (Tauri + нативное окно)
npm run tauri:dev

# Только frontend (мок активности приложений)
npm run dev

# Сборка для продакшена
npm run tauri:build
```

### Браузерное расширение

1. Запустите настольное приложение
2. Откройте раздел Browser
3. Загрузите распакованное расширение из `browser-extension/`

Расширение опрашивает активную вкладку `http`/`https` каждые 15 секунд, пока окно браузера в фокусе, и отправляет имя хоста в настольное приложение.

### Apple Focus Filter

Расширение Swift App Intents в `src-tauri/macos/FocusVeilFocusFilterExtension/` позволяет macOS Focus активировать профиль FocusVeil. Собирается и встраивается через `scripts/build-focus-filter-extension.sh` и `scripts/embed-focus-filter-extension.sh`; профили и состояние передаются через App Group `group.dev.focusveil.desktop`.

### Разрешения macOS

Screen Recording необходим для того, чтобы Quartz мог получать метаданные внешних окон (`CGPreflightScreenCaptureAccess`). Accessibility (`AXIsProcessTrusted`) и Automation отображаются в интерфейсе для текущих и планируемых функций блокировки.

## ■ Структура репозитория

```
src/                          React-фронтенд (App, звуковой движок, мост Tauri, типы)
src-tauri/src/lib.rs          Команды Tauri, SQLite, сэмплер использования, мост браузера, оверлеи
src-tauri/src/bin/            Вспомогательный демон оверлея focusveil-overlayd
src-tauri/macos/              Расширение Swift Apple Focus Filter App Intents
browser-extension/            Мост браузера MV3 (манифест + service worker)
scripts/                      Скрипты сборки / встраивания расширения Focus Filter
docs/                         Заметки по дизайну нативного оверлея и дорожная карта MVP
```

## ■ Лицензия

MIT © [pluttan](https://github.com/pluttan)
