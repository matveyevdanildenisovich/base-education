import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const OWNER_EMAIL = "matveyevdanilproduct@gmail.com";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Требуется авторизация." }, 401);

    const authClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Сессия недействительна." }, 401);

    const db = createClient(url, serviceKey, { auth: { persistSession: false } });
    const userId = authData.user.id;
    const userEmail = String(authData.user.email || "").trim().toLowerCase();

    // Единственная учётная запись владельца закреплена на сервере.
    // Даже если профиль был ошибочно изменён, владелец восстанавливается по подтверждённому email.
    if (userEmail === OWNER_EMAIL) {
      const { error: ownerUpsertError } = await db.from("profiles").upsert({
        id: userId, role: "owner", is_active: true,
        full_name: authData.user.user_metadata?.full_name || "Данил Продукт"
      }, { onConflict: "id" });
      if (ownerUpsertError) throw ownerUpsertError;
    }

    const { data: profile, error: profileError } = await db
      .from("profiles").select("id,full_name,role,is_active").eq("id", userId).maybeSingle();
    if (profileError) {
      console.error("PROFILE LOOKUP ERROR:", profileError);
      return json({ error: "Ошибка чтения профиля", details: profileError.message, code: profileError.code }, 500);
    }
    if (!profile || profile.is_active !== true) return json({ error: "Аккаунт не активен или профиль не найден." }, 403);

    const body = await req.json();
    const action = body.action;
    const isOwner = profile.role === "owner" && userEmail === OWNER_EMAIL;
    const isAdmin = profile.role === "admin" || isOwner;
    const requireAdmin = () => {
      if (!isAdmin) throw new Error("Недостаточно прав: действие доступно только администратору.");
    };
    const requireOwner = () => {
      if (!isOwner) throw new Error("Это действие доступно только Владельцу системы.");
    };

    if (action === "list_catalog") {
      const [{ data: catalogProducts, error: productsError }, { data: catalogCategories, error: categoriesError }] = await Promise.all([
        db.from("products").select("id,name,model,category,category_id,catalog_key,specifications,data,image_url").eq("is_active", true).order("name"),
        db.from("categories").select("id,name,slug").order("name")
      ]);
      if (productsError) throw productsError;
      if (categoriesError) throw categoriesError;
      return json({ products: catalogProducts || [], categories: catalogCategories || [] });
    }

    if (action === "start_attempt") {
      const categoryId = body.category_id;
      if (!categoryId) throw new Error("Выберите категорию.");
      const { data: qs, error: qErr } = await db.from("questions")
        .select("id,question_text,explanation,product_id,products!inner(id,name,model,category_id)")
        .eq("is_active", true).eq("products.category_id", categoryId);
      if (qErr) throw qErr;
      if (!qs?.length) throw new Error("В этой категории пока нет активных вопросов.");
      const candidateIds = qs.map((q: any) => q.id);
      const [{ data: allOptions, error: allOptionsErr }, { data: correctRows, error: correctRowsErr }] = await Promise.all([
        db.from("answer_options").select("id,question_id,answer_text,position").in("question_id", candidateIds).order("position"),
        db.from("correct_answers").select("question_id,option_id").in("question_id", candidateIds)
      ]);
      if (allOptionsErr) throw allOptionsErr;
      if (correctRowsErr) throw correctRowsErr;
      const eligible = qs.filter((q: any) => {
        const questionOptions = (allOptions || []).filter((o: any) => o.question_id === q.id);
        const questionCorrect = (correctRows || []).filter((c: any) => c.question_id === q.id);
        return questionOptions.length === 4 && questionCorrect.length === 1 &&
          questionOptions.some((o: any) => o.id === questionCorrect[0].option_id);
      });
      if (!eligible.length) throw new Error("В этой категории пока нет готовых вопросов. Для каждого вопроса нужны ровно 4 варианта и 1 правильный ответ.");
      // Перемешивание Фишера — Йетса без смещения.
      const shuffled = [...eligible];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const count = Math.max(1, Math.min(Number(body.count) || 10, shuffled.length));
      const selected = shuffled.slice(0, count);
      const { data: attempt, error: aErr } = await db.from("test_attempts").insert({
        user_id: userId, category_id: categoryId, total_questions: selected.length,
        correct_count: 0, score: 0, status: "in_progress", started_at: new Date().toISOString()
      }).select("id").single();
      if (aErr) throw aErr;
      const ids = selected.map(q => q.id);
      const { error: aqErr } = await db.from("attempt_questions").insert(
        ids.map((question_id: string) => ({ attempt_id: attempt.id, question_id }))
      );
      if (aqErr) throw aqErr;
      return json({ attempt_id: attempt.id, questions: selected.map((q: any) => ({
        id: q.id, question_text: q.question_text, explanation: q.explanation,
        product: q.products?.name || q.products?.model || "Товар",
        options: (allOptions || []).filter((o: any) => o.question_id === q.id)
          .map(({ id, answer_text, position }: any) => ({ id, answer_text, position }))
      })) });
    }

    if (action === "submit_attempt") {
      const attemptId = body.attempt_id;
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const { data: attempt, error: attemptErr } = await db.from("test_attempts")
        .select("*").eq("id", attemptId).eq("user_id", userId).maybeSingle();
      if (attemptErr) throw attemptErr;
      if (!attempt || attempt.status !== "in_progress") throw new Error("Попытка не найдена или уже завершена.");
      const { data: assigned, error: assignedErr } = await db.from("attempt_questions")
        .select("question_id").eq("attempt_id", attemptId);
      if (assignedErr) throw assignedErr;
      const questionIds = new Set((assigned || []).map(q => q.question_id));
      if (questionIds.size !== attempt.total_questions) throw new Error("Не удалось проверить состав теста.");
      const { data: correct, error: cErr } = await db.from("correct_answers")
        .select("question_id,option_id").in("question_id", [...questionIds]);
      if (cErr) throw cErr;
      const { data: options, error: opErr } = await db.from("answer_options")
        .select("id,question_id").in("question_id", [...questionIds]);
      if (opErr) throw opErr;
      const validOptions = new Map((options || []).map(o => [o.id, o.question_id]));
      const correctMap = new Map((correct || []).map(c => [c.question_id, c.option_id]));
      const unique = new Map<string, string>();
      for (const a of answers) {
        if (questionIds.has(a.question_id) && validOptions.get(a.option_id) === a.question_id) {
          unique.set(a.question_id, a.option_id);
        }
      }
      if (unique.size !== attempt.total_questions) throw new Error("Ответьте на каждый вопрос один раз.");
      const rows = [...unique.entries()].map(([question_id, selected_option_id]) => ({
        attempt_id: attemptId, question_id, selected_option_id,
        is_correct: correctMap.get(question_id) === selected_option_id,
        created_at: new Date().toISOString()
      }));
      const correctCount = rows.filter(r => r.is_correct).length;
      const score = Math.round(correctCount / attempt.total_questions * 100);
      const { error: insErr } = await db.from("test_answers").insert(rows);
      if (insErr) throw insErr;
      const { error: updErr } = await db.from("test_attempts").update({
        correct_count: correctCount, score, status: "completed", completed_at: new Date().toISOString()
      }).eq("id", attemptId).eq("status", "in_progress");
      if (updErr) throw updErr;
      return json({ correct_count: correctCount, total_questions: attempt.total_questions, score });
    }

    if (action === "my_results") {
      const { data, error } = await db.from("test_attempts")
        .select("id,score,total_questions,correct_count,status,started_at,completed_at,categories(name)")
        .eq("user_id", userId).order("started_at", { ascending: false }).limit(100);
      if (error) throw error;
      return json({ results: data || [] });
    }

    // Сотрудникам возвращаем только категории с количеством готовых вопросов.
    // Правильные ответы и сами ключи никогда не передаются в браузер.
    if (action === "list_test_categories") {
      const { data: cats, error: catsErr } = await db.from("categories")
        .select("id,name,slug").order("name");
      if (catsErr) throw catsErr;
      const { data: qs, error: qErr } = await db.from("questions")
        .select("id,products!inner(category_id)").eq("is_active", true);
      if (qErr) throw qErr;
      const questionIds = (qs || []).map((q: any) => q.id);
      let allOptions: any[] = [];
      let correctRows: any[] = [];
      if (questionIds.length) {
        const [{ data: options, error: optionsErr }, { data: correct, error: correctErr }] = await Promise.all([
          db.from("answer_options").select("id,question_id").in("question_id", questionIds),
          db.from("correct_answers").select("question_id,option_id").in("question_id", questionIds)
        ]);
        if (optionsErr) throw optionsErr;
        if (correctErr) throw correctErr;
        allOptions = options || [];
        correctRows = correct || [];
      }
      const counts = new Map<string, number>();
      for (const q of (qs || [])) {
        const categoryId = q.products?.category_id;
        const opts = allOptions.filter((o: any) => o.question_id === q.id);
        const correct = correctRows.filter((c: any) => c.question_id === q.id);
        if (categoryId && opts.length === 4 && correct.length === 1 && opts.some((o: any) => o.id === correct[0].option_id)) {
          counts.set(categoryId, (counts.get(categoryId) || 0) + 1);
        }
      }
      return json({ categories: (cats || []).map((c: any) => ({
        id: c.id, name: c.name, question_count: counts.get(c.id) || 0
      })) });
    }

    requireAdmin();

    if (action === "import_catalog") {
      const rows = Array.isArray(body.products) ? body.products : [];
      if (!rows.length) throw new Error("Файл каталога пуст.");
      const { data: existingCats, error: catsErr } = await db.from("categories").select("id,name,slug");
      if (catsErr) throw catsErr;
      const categoryMap = new Map((existingCats || []).map((c: any) => [c.name, c.id]));
      const categorySlugMap = new Map((existingCats || []).map((c: any) => [c.name, c.slug]));

      for (const row of rows) {
        if (!categoryMap.has(row.category_name)) {
          const { data: created, error } = await db.from("categories").insert({
            name: row.category_name, slug: row.category_slug, created_at: new Date().toISOString()
          }).select("id").single();
          if (error) throw error;
          categoryMap.set(row.category_name, created.id);
          categorySlugMap.set(row.category_name, row.category_slug);
        }
      }

      const { data: existingProducts, error: productsErr } = await db.from("products")
        .select("id,name,category_id,catalog_key");
      if (productsErr) throw productsErr;

      const existingKeys = new Set((existingProducts || []).map((p: any) => `${p.category_id}|${p.name}`));
      const existingCatalogKeys = new Set((existingProducts || []).map((p: any) => p.catalog_key).filter(Boolean));

      const inserts = rows.filter((r: any) =>
        !existingKeys.has(`${categoryMap.get(r.category_name)}|${r.name}`) &&
        !existingCatalogKeys.has(`${categorySlugMap.get(r.category_name) || r.category_slug}:${String(r.name || '').trim().toLowerCase()}`)
      )
        .map((r: any) => ({
          category_id: categoryMap.get(r.category_name),
          category: r.category_name,
          catalog_key: `${categorySlugMap.get(r.category_name) || r.category_slug}:${String(r.name || '').trim().toLowerCase()}`,
          name: r.name,
          model: r.name,
          specifications: r.specifications || {},
          data: r.data || {},
          is_active: true,
          created_at: new Date().toISOString()
        }));
        const { error } = await db.from("products").insert(inserts.slice(i, i + 50));
        if (error) throw error;
      }
      return json({ imported: inserts.length, skipped: rows.length - inserts.length, total: rows.length });
    }

    if (action === "save_category") {
      const name = String(body.name || "").trim();
      if (!name) throw new Error("Введите название категории.");
      const slug = name.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").replace(/^-|-$/g, "");
      const { data, error } = await db.from("categories").insert({ name, slug, created_at: new Date().toISOString() }).select().single();
      if (error) throw error;
      return json({ category: data });
    }

    if (action === "delete_category") {
      const { error } = await db.from("categories").delete().eq("id", body.id);
      if (error) throw error;
      return json({ success: true });
    }

    if (action === "save_product") {
      const { data: cat, error: catErr } = await db.from("categories").select("name,slug").eq("id", body.category_id).single();
      if (catErr) throw catErr;
      const row: any = {
        category_id: body.category_id, category: cat.name, name: String(body.name || "").trim(),
        model: String(body.name || "").trim(), specifications: body.specifications ?? {},
        data: body.data ?? {}, image_url: body.image_url ?? null, is_active: true,
      const { data: cat, error: catErr } = await db.from("categories").select("name,slug").eq("id", body.category_id).single();
      if (catErr) throw catErr;

      const row: any = {
        category_id: body.category_id,
        category: cat.name,
        name: String(body.name || "").trim(),
        model: String(body.name || "").trim(),
        specifications: body.specifications ?? {},
        data: body.data ?? {},
        image_url: body.image_url ?? null,
        is_active: true,
        ...(!body.id ? {
          catalog_key: `${cat.slug || 'products'}:${String(body.name || '').trim().toLowerCase()}`,
          created_at: new Date().toISOString()
        } : { updated_at: new Date().toISOString() })
      };
      return json({ success: true });
    }

    if (action === "save_question") {
      const productId = body.product_id;
      const text = String(body.question_text || "").trim();
      const opts = Array.isArray(body.options) ? body.options.map((x: any) => String(x).trim()) : [];
      const correctIndex = Number(body.correct_index);
      if (!productId || !text || opts.length !== 4 || opts.some((x: string) => !x) || ![0,1,2,3].includes(correctIndex)) {
        throw new Error("Нужно указать товар, вопрос и ровно четыре полных варианта, один из которых правильный.");
      }
      let questionId = body.id;
      if (questionId) {
        const { error } = await db.from("questions").update({
          product_id: productId, question_text: text, explanation: body.explanation || null, is_active: true
        }).eq("id", questionId);
        if (error) throw error;
        const { error: delCorrect } = await db.from("correct_answers").delete().eq("question_id", questionId);
        if (delCorrect) throw delCorrect;
        const { error: delOpts } = await db.from("answer_options").delete().eq("question_id", questionId);
        if (delOpts) throw delOpts;
      } else {
        const { data, error } = await db.from("questions").insert({
          product_id: productId, question_text: text, explanation: body.explanation || null, is_active: true,
          created_at: new Date().toISOString()
        }).select("id").single();
        if (error) throw error;
        questionId = data.id;
      }
      const { data: inserted, error: optErr } = await db.from("answer_options").insert(
        opts.map((answer_text: string, position: number) => ({ question_id: questionId, answer_text, position }))
      ).select("id,position");
      if (optErr) throw optErr;
      const correctOption = inserted.find((o: any) => o.position === correctIndex);
      const { error: correctErr } = await db.from("correct_answers").insert({
        question_id: questionId, option_id: correctOption.id
      });
      if (correctErr) throw correctErr;
      return json({ success: true, id: questionId });
    }

    if (action === "delete_question") {
      const { error } = await db.from("questions").delete().eq("id", body.id);
      if (error) throw error;
      return json({ success: true });
    }

    if (action === "list_results") {
      requireAdmin();
      const { data, error } = await db.from("test_attempts")
        .select("id,user_id,score,total_questions,correct_count,status,started_at,completed_at,categories(name)")
        .order("started_at", { ascending: false }).limit(500);
      if (error) throw error;
      const ids = [...new Set((data || []).map(x => x.user_id))];
      const { data: people, error: pErr } = await db.from("profiles").select("id,full_name").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
      if (pErr) throw pErr;
      const names = new Map((people || []).map(p => [p.id, p.full_name]));
      return json({ results: (data || []).map(r => ({ ...r, employee: names.get(r.user_id) || r.user_id, category: r.categories?.name })) });
    }

    if (action === "attempt_answers") {
      requireAdmin();
      const attemptId = String(body.attempt_id || "");
      if (!attemptId) throw new Error("Не указана попытка тестирования.");
      const { data: attempt, error: attemptErr } = await db.from("test_attempts")
        .select("id,user_id,score,total_questions,correct_count,status,started_at,completed_at,categories(name)")
        .eq("id", attemptId).maybeSingle();
      if (attemptErr) throw attemptErr;
      if (!attempt) throw new Error("Результат тестирования не найден.");
      const { data: assigned, error: assignedErr } = await db.from("attempt_questions")
        .select("question_id,created_at").eq("attempt_id", attemptId).order("created_at", { ascending: true });
      if (assignedErr) throw assignedErr;
      const questionIds = (assigned || []).map(x => x.question_id);
      if (!questionIds.length) return json({ attempt, answers: [], legacy: true });
      const [{ data: questionsRows, error: questionsErr }, { data: savedRows, error: savedErr },
        { data: optionRows, error: optionErr }, { data: correctRows, error: correctErr }] = await Promise.all([
        db.from("questions").select("id,question_text,explanation,product_id,products(name,model)").in("id", questionIds),
        db.from("test_answers").select("question_id,selected_option_id,is_correct").eq("attempt_id", attemptId),
        db.from("answer_options").select("id,question_id,answer_text,position").in("question_id", questionIds).order("position", { ascending: true }),
        db.from("correct_answers").select("question_id,option_id").in("question_id", questionIds)
      ]);
      if (questionsErr) throw questionsErr;
      if (savedErr) throw savedErr;
      if (optionErr) throw optionErr;
      if (correctErr) throw correctErr;
      const qMap = new Map<string, any>((questionsRows as any[] || []).map(q => [q.id, q]));
      const aMap = new Map<string, any>((savedRows as any[] || []).map(a => [a.question_id, a]));
      const correctMap = new Map<string, string>((correctRows as any[] || []).map(a => [a.question_id, a.option_id]));
      const answers = questionIds.map((questionId, index) => {
        const q = qMap.get(questionId);
        const saved = aMap.get(questionId);
        const correctId = correctMap.get(questionId);
        const options = (optionRows || []).filter(o => o.question_id === questionId).map(o => ({
          id: o.id, answer_text: o.answer_text, selected: o.id === saved?.selected_option_id,
          correct: o.id === correctId
        }));
        return { number: index + 1, question_id: questionId, question_text: q?.question_text || "Вопрос недоступен (возможно, он был удалён).",
          explanation: q?.explanation || "", product: q?.products?.name || q?.products?.model || "",
          selected_option_id: saved?.selected_option_id || null, is_correct: saved ? !!saved.is_correct : null,
          options, has_saved_answer: !!saved };
      });
      return json({ attempt, answers, legacy: !(savedRows || []).length });
    }

    if (action === "list_employees") {
      const { data: users, error: uErr } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (uErr) throw uErr;
      const ids = (users.users || []).map(u => u.id);
      const { data: profiles, error: pErr } = await db.from("profiles").select("*").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
      if (pErr) throw pErr;
      const byId = new Map<string, any>((profiles as any[] || []).map(p => [p.id, p]));
      return json({ employees: (users.users || []).map(u => ({ id: u.id, email: u.email, ...(byId.get(u.id) || {}) })) });
    }

    if (action === "create_employee") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const requestedRole = body.role === "admin" ? "admin" : "employee";
      if (!email || password.length < 8) throw new Error("Укажите email и пароль не короче 8 символов.");
      if (email === OWNER_EMAIL) throw new Error("Учётная запись Владельца уже закреплена и не может быть создана повторно.");
      if (requestedRole === "admin") requireOwner();
      const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: body.full_name || "" } });
      if (error) throw error;
      const { error: pErr } = await db.from("profiles").upsert({
        id: data.user.id, full_name: body.full_name || null, role: requestedRole, is_active: true
      });
      if (pErr) { await db.auth.admin.deleteUser(data.user.id); throw pErr; }
      return json({ success: true, id: data.user.id, role: requestedRole });
    }

    if (action === "update_employee") {
      const targetId = String(body.id || "");
      if (!targetId) throw new Error("Не указан пользователь.");
      if (targetId === userId) throw new Error("Нельзя изменять собственную учётную запись из панели пользователей.");
      const { data: target, error: targetErr } = await db.from("profiles")
        .select("id,role,is_active").eq("id", targetId).maybeSingle();
      if (targetErr) throw targetErr;
      if (!target) throw new Error("Профиль пользователя не найден.");
      if (target.role === "owner" || targetId === userId && isOwner) {
        throw new Error("Учётную запись Владельца нельзя изменять.");
      }
      if (!isOwner && target.role !== "employee") {
        throw new Error("Администратор может изменять только учётные записи сотрудников. Другими администраторами управляет Владелец.");
      }
      const changes: any = {};
      if (typeof body.is_active === "boolean") changes.is_active = body.is_active;
      if (body.role === "admin" || body.role === "employee") {
        requireOwner();
        changes.role = body.role;
      }
      if (!Object.keys(changes).length) throw new Error("Не указаны изменения профиля.");
      const { error } = await db.from("profiles").update(changes).eq("id", targetId);
      if (error) throw error;
      return json({ success: true });
    }

    if (action === "delete_employee") {
      const targetId = String(body.id || "");
      if (!targetId || targetId === userId) throw new Error("Нельзя удалить собственную учётную запись.");
      const { data: target, error: targetErr } = await db.from("profiles")
        .select("id,role").eq("id", targetId).maybeSingle();
      if (targetErr) throw targetErr;
      if (!target) throw new Error("Профиль пользователя не найден.");
      if (target.role === "owner") throw new Error("Учётную запись Владельца нельзя удалить.");
      if (!isOwner && target.role !== "employee") {
        throw new Error("Администратор не может удалять других администраторов. Это право есть только у Владельца.");
      }
      const { error } = await db.auth.admin.deleteUser(targetId);
      if (error) throw error;
      return json({ success: true });
    }

    return json({ error: "Неизвестное действие." }, 400);
  } catch (error) {
    return json({ error: error?.message || "Внутренняя ошибка сервера." }, 400);
  }
});
