# Telegram text intake and replay protection (#5)

In the linked private chat, send one message:

```text
/wine
Название: Саперави
Производитель: Название винодельни
Год: 2022
```

`Бренд` can be supplied instead of or alongside `Производитель`. Optional fields: `Страна`, `Регион`, `Сорт`, `Тип` and `Крепость`. Omit the year if unknown; the bot asks for four digits. Text stays out of image recognition and web lookup. The button confirms saving; sending the input does not write anything.

The existing import RPC stores a receipt per owner and request ID. The worker now derives that ID from the trusted chat and source (message ID for text or the completing photo, album ID for a pair in an album). A separate random callback token remains valid only for the current draft. Redelivery of that source under the new worker gives the same request ID, even after restart or manual year confirmation. This does not retroactively recognize receipts made by the older worker, resume expired drafts, deduplicate newly sent photos with new IDs, or attach image files to the journal. No new SQL privileges or migration are needed for this slice.

Focused regression: `PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests -p telegram_label_workflow_test.py`.
