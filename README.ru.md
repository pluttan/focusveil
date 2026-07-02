![Header](header.png)

<div align="center">

# FocusVeil

**macOS-приложение для фокусировки: отслеживание использования, сессии Pomodoro, оверлеи veil/block и фоновый звук**

[![License](https://img.shields.io/badge/license-MIT-2C2C2C?style=for-the-badge&labelColor=1E1E1E)](LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri_2-FFC131?style=for-the-badge&logo=tauri&labelColor=1E1E1E)](https://tauri.app)
[![React](https://img.shields.io/badge/React_18-61DAFB?style=for-the-badge&logo=react&labelColor=1E1E1E)](https://react.dev)
[![Rust](https://img.shields.io/badge/Rust-DEA584?style=for-the-badge&logo=rust&labelColor=1E1E1E)](https://www.rust-lang.org)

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

## ■ Скриншоты

<div align="center">

![Screenshot](screenshots/main.png)

*Главное окно приложения с сессией фокусировки и отслеживанием использования*

</div>

## ■ Запуск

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

### Browser Extension

1. Run the desktop app
2. Open the Browser section
3. Load the unpacked extension from `browser-extension/`

The extension samples the active `http`/`https` tab every 15s while the browser window is focused and POSTs the hostname to the desktop app.

### Apple Focus Filter

The Swift App Intents extension under `src-tauri/macos/FocusVeilFocusFilterExtension/` lets a macOS Focus activate a FocusVeil profile. Build and embed it with `scripts/build-focus-filter-extension.sh` and `scripts/embed-focus-filter-extension.sh`; profiles and state are exchanged through the `group.dev.focusveil.desktop` App Group.

### macOS Permissions

Screen Recording is required for Quartz to expose external window metadata (`CGPreflightScreenCaptureAccess`). Accessibility (`AXIsProcessTrusted`) and Automation are surfaced in the UI for current and upcoming blocking features.

## ■ Repository Structure

```
src/                          React frontend (App, sound engine, Tauri bridge, types)
src-tauri/src/lib.rs          Tauri commands, SQLite, usage sampler, browser bridge, overlays
src-tauri/src/bin/            focusveil-overlayd accessory overlay daemon
src-tauri/macos/              Swift Apple Focus Filter App Intents extension
browser-extension/            MV3 browser bridge (manifest + service worker)
scripts/                      Build / embed scripts for the Focus Filter extension
docs/                         Native overlay design notes and MVP roadmap
```

## ■ License

MIT © [pluttan](https://github.com/pluttan)
