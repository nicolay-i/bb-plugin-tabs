# Открытие страницы из Chat Tabs

Плагин-владелец сам открывает свои `navPanel` через `useBbNavigate().toPluginPanel`. Подписка нужна в невидимом `experimental_appOverlay`, а не внутри самой панели: команда приходит и с других экранов. Для Chat Tabs нужен BB с `useBbContext().experimental_pluginPanel` (проверено на BB 0.51.0).

Вкладки принимают `/plugins/<pluginId>/<path>[/<subPath>]` или полный адрес с точным `window.location.origin`. Не более 1024 символов. `pluginId` и `path` — `[A-Za-z0-9_-]+`, сегменты `subPath` — `[A-Za-z0-9._~-]+` без `.` и `..` (включая `..` внутри сегмента). Проценты, пустые сегменты, query и hash запрещены. Полный адрес хранится как путь, без origin.

В том же `window` отправитель сверяет `pluginId` с `useSdk().plugins.list()`, затем отправляет `bb-chat-tabs:page-open:v1` с `{ requestId, pluginId, path, subPath? }`. Владелец сверяет `pluginId`, проверяет явный список своих панелей и форму адреса, вызывает SDK и отправляет `bb-chat-tabs:page-opened:v1` с `{ requestId, pluginId }`. Ответ означает «команда принята», не «панель загрузилась». Чужой/ошибочный запрос игнорируется. Без ответа за 1 с отправитель получает `unsupported` («плагин не поддерживает открытие»). Реализация отправителя — `lib/plugin-page.ts`; подключение к полосе вкладок в этот контракт не входит.

Пример для панели `board` (используй ту же константу `path` при регистрации `navPanel`):

```tsx
import { useEffect } from "react";
import { experimental_usePluginId, useBbNavigate } from "@get-bb/plugin-sdk/app";

const path = "board";

export function ChatTabsReceiver() {
  const pluginId = experimental_usePluginId();
  const navigate = useBbNavigate();

  useEffect(() => {
    const receive = (event: Event) => {
      const request: unknown = (event as CustomEvent<unknown>).detail;
      if (
        typeof request !== "object" ||
        request === null ||
        !("pluginId" in request) ||
        request.pluginId !== pluginId ||
        !("path" in request) ||
        request.path !== path ||
        !("requestId" in request) ||
        typeof request.requestId !== "string" ||
        request.requestId.length !== 32 ||
        /[^0-9a-f]/.test(request.requestId)
      ) {
        return;
      }
      const subPath = "subPath" in request ? request.subPath : undefined;
      if (
        subPath !== undefined &&
        (typeof subPath !== "string" ||
          `/plugins/${pluginId}/${path}/${subPath}`.length > 1024 ||
          subPath
            .split("/")
            .some(
              (part) =>
                /[^A-Za-z0-9._~-]/.test(part) || !part || part === "." || part.includes(".."),
            ))
      ) {
        return;
      }
      navigate.toPluginPanel(path, { subPath });
      window.dispatchEvent(
        new CustomEvent("bb-chat-tabs:page-opened:v1", {
          detail: { requestId: request.requestId, pluginId },
        }),
      );
    };
    window.addEventListener("bb-chat-tabs:page-open:v1", receive);
    return () => window.removeEventListener("bb-chat-tabs:page-open:v1", receive);
  }, [navigate, pluginId]);

  return null;
}

// В definePluginApp:
// app.slots.experimental_appOverlay({ id: "chat-tabs-receiver", component: ChatTabsReceiver });
```

Проверки предотвращают случайное открытие чужой, неизвестной или незарегистрированной страницы и передачу произвольных URL. Это **не авторизация**: плагины делят `window`, поэтому могут читать и подделывать события и ответы. Не передавай секреты, не используй протокол для привилегированных действий; сама панель и её сервер сохраняют свои проверки доступа.
