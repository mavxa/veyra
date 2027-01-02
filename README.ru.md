<p align="center">
  <img src="public/banner-veyra.png" width="640" alt="Veyra">
</p>

<p align="center"><a href="README.md">English</a> · <b>Русский</b></p>

<p align="center">
  <strong>Выборочная маршрутизация в OpenWrt через LuCI</strong><br>
  Направляйте трафик сайта, устройства или подсети через Xray. Остальной трафик пойдёт обычным маршрутом.
</p>

<p align="center">
  <a href="docs/reference.md"><img alt="Docs · LuCI" src="https://img.shields.io/badge/Docs-LuCI-087ab5?style=for-the-badge&amp;logo=gitbook"></a>
  <a href="#установка"><img alt="OpenWrt · APK + IPK" src="https://img.shields.io/badge/OpenWrt-APK%20%2B%20IPK-0076a8?style=for-the-badge&amp;logo=openwrt"></a>
  <a href="https://github.com/mavxa/veyra/releases/tag/v1.0.0"><img alt="Release · v1.0.0" src="https://img.shields.io/badge/Release-v1.0.0-598014?style=for-the-badge"></a><br>
  <a href="https://github.com/mavxa/veyra/actions/workflows/build.yml"><img alt="CI · GitHub Actions" src="https://img.shields.io/github/actions/workflow/status/mavxa/veyra/build.yml?branch=main&amp;style=for-the-badge&amp;logo=github"></a>
  <a href="LICENSE"><img alt="License · MIT" src="https://img.shields.io/badge/License-MIT-535e74?style=for-the-badge"></a>
  <a href="https://github.com/mavxa/veyra/stargazers"><img alt="GitHub · Star" src="https://img.shields.io/badge/GitHub-Star-63622b?style=for-the-badge&amp;logo=github"></a>
</p>

<p align="center"><a href="#зачем-veyra">Зачем Veyra</a> · <a href="#установка">Установка</a> · <a href="#возможности">Возможности</a> · <a href="#скриншоты">Скриншоты</a></p>

## Зачем Veyra

Выберите для телевизора группу серверов с резервом, направьте рабочий трафик через существующий VPN-интерфейс, а игры оставьте на прямом подключении. Всё настраивается в LuCI сразу для всей сети.

- **Контролируйте смену сервера.** Закрепите избранный узел или включите автовыбор по задержке, её разбросу и сбоям. Пока текущий сервер исправен, для переключения другой узел должен выиграть несколько проверок подряд.
- **Узнайте, почему сайт пошёл именно этим маршрутом.** Укажите домен и IP устройства, чтобы увидеть приоритетное правило. Сравните его с активными правилами и посмотрите, какой маршрут выбрал Xray.
- **Соберите подписки и ручные ссылки в одном каталоге.** Исключите ненужные узлы по стране или имени. Если включить [обновление пула по расписанию](docs/reference.md#guarded-live-updates), Veyra проверит новые серверы до переключения. При совместимом обновлении открытые соединения завершатся на прежних узлах. Полный перезапуск их прервёт.

**Поддержка ядер** · Veyra 1.0.0 и служба OpenWrt используют **Xray-core**. В сборке из исходников CLI поддерживает отдельный каталог **sing-box**. Задайте в `VEYRA_DIR` приватную тестовую директорию вне `/etc/veyra`. Передайте `veyra sing-box-add` такой же JSON, как для `veyra add`, затем выполните `veyra sing-box-check`.

Команда `veyra sing-box-list` показывает `singBoxError` для каждого профиля, включая отключённые и невыбранные. Значение `null` означает, что Veyra умеет преобразовать профиль. Для проверки выбранной конфигурации установленным ядром выполните `veyra sing-box-check`.

Если доступно несколько серверов, URLTest при активном использовании проверяет `https://www.gstatic.com/generate_204` через каждый прокси раз в три минуты. Переменная `VEYRA_HEALTH_MINUTES` задаёт интервал в 1, 3, 5 или 10 минут. Допустимы режимы избранного `all` и `only`. Для закрепления узла передайте `veyra sing-box-select` JSON `{"id":"…"}`, для возврата к URLTest — `{"id":"auto"}`. При отказе всех прокси прямой выход сохраняется только для явно заданных исключений.

Команда `veyra sing-box-run` запускает SOCKS и HTTP на `127.0.0.1:11808` на переднем плане. Для доменных правил передайте `veyra sing-box-routes` JSON вида `{"routes":{"block":["ads.example"],"direct":["example.org"]}}`. Блокировка приоритетнее прямого выхода. Откат каталога выполняет `veyra sing-box-rollback`.

| Проверки CLI | Результат |
|---|---|
| sing-box 1.14.13 на Linux | Проверены конфигурации HTTP, SOCKS5, Shadowsocks, Trojan, VMess, VLESS TLS/REALITY, Hysteria2 без обфускации, WS, базового gRPC и HTTPUpgrade |
| Linux netns | Экспериментальный TProxy для IPv4/IPv6, доменные и IP-списки, правила устройств, привязка к интерфейсу и группы leastPing через URLTest. Пустая группа блокирует трафик. Остальной LAN-трафик без совпадений идёт напрямую. |
| OpenWrt ARM64, 1.14.7-pdk-r31 | Изменение каталога, откат и HTTPS через SOCKS и HTTP-прокси. Нужен вход mixed. |
| Ограничения | Пока недоступны резервные группы, групповой DNS, прямой выход при отказе группы, geosite, geoip, XHTTP, цепочки, mux, фрагментация, REALITY spiderX и gRPC authority или multi. Служба OpenWrt и LuCI работают с Xray. |

### Переход с Podkop или HydraRoute

**Podkop** · Чтобы не собирать правила заново, откройте **Маршрутизация → Импорт из Podkop · main**. Проверьте в черновике домены, подсети и совместимые списки сообщества из основной секции прокси. Затем выберите для этих правил группы серверов Veyra. Импорт разовый. Для конвертации списков SRS нужна утилита sing-box. Не включайте два перехватчика LAN одновременно.

**[HydraRoute для OpenWrt](https://github.com/Ground-Zerro/hydraroute-openwrt)** · Если вы уже направляете трафик через VPN-интерфейсы, их можно использовать и в Veyra вместе с группами Xray. В LuCI для каждой группы можно задать резерв и поведение при сбое, проверить выбранный маршрут и [откатить неудачное изменение правил](docs/reference.md#guarded-live-updates).

![Обзор Veyra в теме Vantage](public/theme-vantage.png)

## Установка

Скачайте из [Veyra 1.0.0](https://github.com/mavxa/veyra/releases/tag/v1.0.0) пакет `veyra` под свою архитектуру, пакет `luci-app-veyra` и `SHA256SUMS`. Скопируйте их в пустой каталог на роутере. Понадобятся LuCI, SSH и доступ к репозиториям пакетов.

| OpenWrt | Как узнать архитектуру | Пара пакетов |
|---|---|---|
| 25.12 / apk | `cat /etc/apk/arch` | APK ядра и APK LuCI `noarch` |
| 24.10 / opkg | `opkg print-architecture` | IPK ядра и IPK LuCI `all` |

Архитектуры ядра — `x86_64`, `aarch64_cortex-a53` и `mipsel_24kc`. Для OpenWrt Snapshot проверьте формат пакетов и архитектуру. Эту ветку отдельно не тестировали.

> [!IMPORTANT]
> Используйте Xray от 26.11.9. В QEMU на OpenWrt 24.10.5 штатный Xray 25.1.30 не прошёл проверку конфигурации. С 26.12.22 сервис запустился. Перед настройкой проверьте `xray version`. Для загрузки геоданных из интерфейса нужен apk.

Сверьте вывод `sha256sum` с файлом из релиза до установки. Пакеты без подписи. Выполните только блок для своего менеджера пакетов.

**APK**

```sh
sha256sum ./*.apk
apk update
apk add --simulate --allow-untrusted ./veyra-*.apk ./luci-app-veyra-*.apk
apk add --allow-untrusted ./veyra-*.apk ./luci-app-veyra-*.apk
/etc/init.d/rpcd reload
```

**IPK**

```sh
sha256sum ./*.ipk
opkg update
opkg install ./veyra_*.ipk ./luci-app-veyra_*.ipk
/etc/init.d/rpcd reload
```

**Обновляете Veyra?** Заранее сохраните в защищённом месте `/etc/veyra`, `/etc/config/veyra`, локальные изменения и предыдущую пару пакетов. Каталог и резервные копии содержат ключи в открытом виде. Проверьте [совместимость при откате](docs/reference.md#arm64-rollback-checks).

<details>
<summary>KeeneticOS + Entware · экспериментальная сборка для самостоятельных тестов</summary>

**На роутерах Keenetic не проверялась.** Только CLI и локальный SOCKS5 на `127.0.0.1:10808`. Нет LuCI, автозапуска и перехвата LAN. Следующие разделы относятся к OpenWrt.

Установите [Entware](https://support.keenetic.com/titan/kn-1811/en/20980-installing-the-entware-repository-on-a-usb-drive.html). Проверьте `opkg print-architecture`. Скачайте только один IPK `veyra-entware` под `aarch64-3.10` или `mipsel-3.4`, сверьте SHA-256 и убедитесь, что доступен совместимый Xray. Версия в Entware может быть старее требуемой.

Выполните `opkg install ./veyra-entware_*.ipk`. Передайте JSON вида `{"links":"<ссылка на сервер>"}` на стандартный ввод `/opt/bin/veyra add`. Выполните `/opt/bin/veyra check`, затем запустите `/opt/bin/veyra run` на переднем плане. Конфигурация и ключи хранятся в `/opt/etc/veyra`.

</details>

## Первое подключение

1. Откройте **LuCI → Службы → Veyra** через доверенное соединение. После чистой установки служба и перехват LAN выключены.
2. В **Подписках** добавьте доверенную HTTPS-подписку или вставьте ссылку на сервер. Проверьте список узлов, исключите ненужные и сохраните.
3. В **Серверах** проверьте и закрепите один рабочий узел. Нажмите **Применить и перезапустить**. В **Обзоре** проверьте статус службы и выбранный сервер.
4. На роутере выполните HTTPS-запрос через локальный SOCKS с разрешением имени на стороне прокси.

```sh
curl -fsS --max-time 15 --proxy socks5h://127.0.0.1:10808 https://example.org/
```

При успехе вернётся HTML. Теперь можно включить **Автовыбор** и **Автозапуск**. Устройства LAN пока используют прежние маршруты.

## Маршрутизация LAN

Оставьте второй SSH-сеанс открытым. Проверьте наличие `nft`, `kmod-nft-tproxy` и `ip-full`. Освободите таблицу и приоритет `22085`, метку `0x5645`. Отключите другие прозрачные прокси и ускорение потоков (flow offloading). Не открывайте порты 12345 и 12346 со стороны WAN.

1. В **Маршрутизации** добавьте домен, например `example.org`, в список прокси. Проверьте правило с адресом клиента. Для правил по устройствам закрепите IP в DHCP.
2. В `/etc/config/veyra` задайте доверенный LAN-мост и адрес роутера по примеру ниже. Для перехвата IPv6 укажите ULA, иначе IPv6 пойдёт напрямую. Перенаправление DNS отправляет TCP/UDP на порту 53 локальному резолверу роутера.
3. Включите **Направлять трафик LAN через Xray** в настройках, сохраните и выполните `/etc/init.d/veyra validate`. При успехе примените настройки и перезапустите службу. Дождитесь успешных проверок, откройте сайт с устройства в LAN и посмотрите решение в **Диагностике**. Проверьте и сайт с прямым маршрутом. В гибридном режиме часть трафика проходит мимо Xray с учётом [ограничений по портам и правилам](docs/reference.md#hybrid-interception).

Пример для шага 2. Создайте файл, если его нет, или измените существующую секцию `main`. Подставьте свой интерфейс и адрес, затем обновите страницу LuCI.

```uci
config service 'main'
    option interface 'br-lan'
    option ipv4 '10.77.0.1'
    option lan_enabled '0'
```

> **При сбое** после нескольких неудачных проверок трафик по умолчанию может пойти напрямую. Дополнительная блокировка действует только на перехватываемый трафик при наличии таблицы nftables. Она не защищает при ранней загрузке и остановке службы. Полный перезапуск разрывает перехваченные соединения. Чтобы оставить только локальный SOCKS, выключите перехват LAN и перезапустите службу.

## Возможности

| Раздел | Что можно сделать |
| --- | --- |
| Серверы | Импортировать VLESS, Trojan, VMess AEAD, Shadowsocks AEAD, Hysteria2, HTTP CONNECT и SOCKS5. Настроить транспорт, включая XHTTP, и собрать цепочку из двух совместимых узлов. |
| Подписки | Объединить несколько источников и ручные ссылки, посмотреть изменения, исключить узлы по стране или имени, задать расписание и проверять новые серверы. Для QR нужна поддержка браузера. |
| Автовыбор | Закрепить узел или выбирать по задержке, её разбросу и сбоям. Задать приоритет избранного и время удержания, просмотреть историю переключений. |
| Группы | Выбрать leastPing, leastLoad, random или roundRobin. Добавить резервную группу и выбрать блокировку или прямой выход при отказе всех узлов. |
| Правила | Направлять домены, IP-подсети и устройства в группу или интерфейс. Проверять пересечения, импортировать списки Podkop и обновлять списки по HTTPS. Экспериментальный Auto Detect по умолчанию выключен. |
| DNS | Использовать резолвер роутера или подключить dnsproxy для DoH/DoT. Задать DNS для отдельных групп. Связь с dnsmasq или AdGuard Home настраивается вручную. |
| Мониторинг | Смотреть решения Xray, доступность сервисов и выборочную статистику устройств и серверов за период до семи дней. При неоднозначном совпадении инспектор TCP помечает интерфейс как неподтверждённый. |
| Восстановление | Проверять конфигурацию, восстанавливать снимок каталога и тестировать обновления пула по расписанию. При совместимом обновлении текущие соединения могут завершиться на старых узлах, пока работает Xray. |

**Порядок правил** — блокировки доменов, прямые домены, устройства, группы, интерфейсы и общие списки прокси. Для скрытых имён могут потребоваться IP-правила. VLESS и Trojan требуют TLS или REALITY. HTTP CONNECT и SOCKS5 сами по себе не шифруют канал до прокси.

[Ограничения транспортов](docs/reference.md#scope) · [Группы](docs/reference.md#server-groups) · [Обновления без перезапуска](docs/reference.md#guarded-live-updates) · [Поведение при сбоях](docs/reference.md#lan-outage-policy)

## Скриншоты

**iPhone · LuCI r76** — Тёмная и светлая темы. Нажмите на снимок, чтобы открыть его в полном размере.

<p align="center">
  <a href="public/mobile-dark.png"><img width="34%" src="public/mobile-dark.png" alt="Тёмная · iPhone"></a>
  <a href="public/mobile-light.png"><img width="34%" src="public/mobile-light.png" alt="Светлая · iPhone"></a>
</p>

| Серверы | Подписки |
| :---: | :---: |
| [![Серверы](public/servers.png)](public/servers.png) | [![Подписки](public/subscriptions.png)](public/subscriptions.png) |

<details>
<summary><b>Группы, маршрутизация, списки и устройства</b></summary>

| Группы | Маршрутизация |
| :---: | :---: |
| [![Группы](public/groups.png)](public/groups.png) | [![Маршрутизация](public/routing.png)](public/routing.png) |

| Списки | Устройства |
| :---: | :---: |
| [![Списки](public/lists.png)](public/lists.png) | [![Устройства](public/devices.png)](public/devices.png) |

</details>

<details>
<summary><b>DNS, настройки, статистика и диагностика</b></summary>

| DNS | Настройки |
| :---: | :---: |
| [![DNS](public/dns.png)](public/dns.png) | [![Настройки](public/settings.png)](public/settings.png) |

| Статистика | Диагностика |
| :---: | :---: |
| [![Статистика](public/statistics.png)](public/statistics.png) | [![Диагностика](public/diagnostics.png)](public/diagnostics.png) |

</details>

<details>
<summary><b>Журналы</b></summary>

![Журналы](public/logs.png)

</details>

<details>
<summary><b>Темы LuCI и праздничное оформление</b></summary>

| Vantage | Vantage · Праздничная |
| :---: | :---: |
| [![Vantage](public/theme-vantage.png)](public/theme-vantage.png) | [![Vantage · Праздничная](public/theme-vantage-christmas.png)](public/theme-vantage-christmas.png) |

| Bootstrap | Bootstrap · Праздничная |
| :---: | :---: |
| [![Bootstrap](public/theme-bootstrap.png)](public/theme-bootstrap.png) | [![Bootstrap · Праздничная](public/theme-bootstrap-christmas.png)](public/theme-bootstrap-christmas.png) |

| Glass | Glass · Праздничная |
| :---: | :---: |
| [![Glass](public/theme-glass.png)](public/theme-glass.png) | [![Glass · Праздничная](public/theme-glass-christmas.png)](public/theme-glass-christmas.png) |

</details>

## Решение проблем

- **Нет пункта в LuCI** — Проверьте установку обоих пакетов, перезагрузите rpcd и заново войдите в LuCI.
- **SOCKS не отвечает** — Выполните `veyra check` и `/etc/init.d/veyra status`. Проверьте время на роутере, сертификаты и настройки сервера. Перед проверкой большого пула закрепите один рабочий узел.
- **Сайт идёт напрямую** — Проверьте состояние LAN, версию IP и приоритет правил. Временно включите запись решений и сравните сохранённые правила с запущенной конфигурацией. В журнале могут остаться посещённые адреса.
- **Проблема после обновления** — Восстановление каталога меняет сохранённые данные. Проверьте их и примените отдельно, чтобы обновить запущенный процесс.

[CLI и разработка](docs/reference.md#local-development) · [Справочник на английском](docs/reference.md) · [Сообщить о проблеме](https://github.com/mavxa/veyra/issues) · [MIT](LICENSE)

В отчёте укажите версии OpenWrt, Veyra и Xray. Удалите ссылки на подписки, ключи, IP-адреса и личные данные из журналов.
