WOODLINE — база знаний и обучение сотрудников

Файлы:
index.html — каталог товаров (исходный Woodline.html, сохранён без изменения содержимого каталога, добавлена проверка входа).
login.html — вход сотрудников по Email и паролю.
admin.html — защищённая заготовка панели администратора.
test.html — заготовка страницы тестирования.
config.js — публичные параметры Supabase.
Фото/ — локальные фотографии товаров.

Важно:
1. Не добавляйте в проект Supabase Secret key или service_role key.
2. Админ-панель и тесты пока не выполняют CRUD/оценивание: следующим этапом нужно развернуть защищённые Supabase Edge Functions и проверить/добавить RLS политики.
3. В Supabase Auth URL Configuration после публикации добавьте GitHub Pages URL в Redirect URLs.
4. Включите GitHub Pages для ветки main и папки root.
