import { WAY_HOST } from "@/components/mentorDates.mjs";
import { createRouter, createWebHistory } from "vue-router";
import { routeAllowed } from "@/composables/useFeatures.js";
import HomeView from "../views/HomeView.vue";
import LoginView from "../views/LoginView.vue";

// Всё, кроме главной и входа, грузится по требованию. Раньше половина разделов
// лежала в общем бандле и приезжала на телефон при первом открытии — вместе с
// редактором диаграмм, читалкой и словарём, в которые с телефона заходят раз
// в месяц.

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: "/",
      name: "home",
      component: HomeView,
    },
    {
      path: "/mdToPdf",
      name: "mdToPdf",
      component: () => import("@/views/MdToMdfView.vue"),
    },
    {
      path: "/login",
      name: "login",
      component: LoginView,
    },
    {
      path: "/account",
      name: "account",
      component: () => import("@/views/AccountView.vue"),
    },
    {
      // Админка вкусняшек: какие разделы, слои и сервисы включены.
      path: "/admin",
      name: "admin",
      component: () => import("@/views/AdminView.vue"),
    },
    {
      path: "/skills",
      name: "Skills",
      component: () => import("../views/SkillsView.vue"),
    },
    {
      path: "/skill-tree",
      name: "SkillTree",
      component: () => import("../views/SkillTreeView.vue"),
    },
    {
      path: "/pdfReader",
      name: "pdfReader",
      component: () => import("@/views/PdfReaderView.vue"),
    },
    {
      path: "/pdf-editor",
      name: "pdfEditor",
      component: () => import("@/views/PdfEditorView.vue"),
      meta: { calm: true, noWeather: true },
    },
    {
      path: "/vocabulary",
      name: "Vocabulary",
      component: () => import("@/views/VocabularyView.vue"),
    },
    {
      path: "/diagrams",
      name: "Diagrams",
      component: () => import("../views/DiagramsView.vue"),
    },
    {
      path: "/diagrams/:id",
      name: "DiagramEditor",
      component: () => import("../views/DiagramEditorView.vue"),
    },
    {
      path: "/budget",
      name: "Budget",
      component: () => import("../views/budget/BudgetView.vue"),
    },
    {
      path: "/journey",
      name: "JourneyMap",
      component: () => import("../views/JourneyMapView.vue"),
    },
    {
      path: "/learning-skills",
      name: "LearningSkills",
      component: () => import("../views/LearningSkillsView.vue"),
    },
    {
      path: "/testing",
      name: "Testing",
      component: () => import("../views/TestingView.vue"),
    },
    {
      path: "/discipline",
      name: "Discipline",
      component: () => import("../views/DisciplineView.vue"),
    },
    {
      path: "/today",
      name: "Workspace",
      component: () => import("../views/WorkspaceView.vue"),
    },
    {
      // Доски: бесконечный холст для раскладки мыслей (Excalidraw).
      path: "/boards",
      name: "Boards",
      component: () => import("../views/BoardsView.vue"),
    },
    {
      // fullscreen — холст занимает экран целиком, без нижнего меню телефона.
      path: "/boards/:id",
      name: "Board",
      component: () => import("../views/BoardView.vue"),
      meta: { calm: true, noWeather: true, fullscreen: true },
    },
    {
      // Календарь: события, пары, встречи; сверка с Google Calendar.
      path: "/calendar",
      name: "Calendar",
      component: () => import("../views/CalendarView.vue"),
      meta: { noWeather: true },
    },
    {
      path: "/sport",
      name: "Sport",
      component: () => import("../views/SportView.vue"),
    },
    {
      // Мобильный ввод дня: фото, вес, галочки. Отдельная раскладка, не адаптив.
      path: "/sport/today",
      name: "SportToday",
      component: () => import("../views/SportTodayView.vue"),
    },
    {
      path: "/travel",
      name: "TravelCountries",
      component: () => import("../views/travel/TravelCountriesView.vue"),
    },
    {
      path: "/travel/countries/:id",
      name: "TravelCountry",
      component: () => import("../views/travel/CountryView.vue"),
    },
    {
      path: "/travel/trips/:id",
      name: "Trip",
      component: () => import("../views/travel/TripView.vue"),
    },
    {
      // Режим «в поездке» для телефона: без :id открывает активную поездку.
      path: "/travel/today/:id?",
      name: "TripToday",
      component: () => import("../views/travel/TripTodayView.vue"),
    },
    {
      path: "/library",
      name: "Library",
      component: () => import("../views/LibraryView.vue"),
    },
    {
      path: "/roadmap",
      name: "Roadmap",
      component: () => import("../views/RoadmapView.vue"),
    },
    {
      // Экран чтения для телефона: отдельная раскладка, не адаптив.
      path: "/roadmap/today",
      name: "RoadmapToday",
      component: () => import("../views/RoadmapTodayView.vue"),
    },
    {
      // Хаб — все планы на одной доске-космосе, docs/hub-module.md (back-m).
      // calm — без листопада: листья поверх открытого космоса неуместны.
      path: "/hub",
      name: "Hub",
      component: () => import("../views/HubView.vue"),
      meta: { calm: true, noWeatherOnPhone: true },
    },
    {
      path: "/hub/:id",
      name: "HubPlan",
      component: () => import("../views/HubPlanView.vue"),
      meta: { calm: true, noWeatherOnPhone: true },
    },
    {
      // Артефакты: HTML от ИИ по стандарту сайта, прогресс в базе сайта.
      // /artifacts/:id открывает артефакт поверх списка.
      path: "/artifacts/:id?",
      name: "Artifacts",
      component: () => import("../views/ArtifactsView.vue"),
      meta: { calm: true, noWeather: true },
    },
    {
      // Дорожная карта разработки бизнеса. С /roadmap не пересекается: там учёба.
      path: "/venture",
      name: "Venture",
      component: () => import("../views/VentureView.vue"),
    },
    {
      // Архитектура сервисов: C4-модель, сценарии, механизмы, стадии.
      // calm — без листопада: листья падали поверх редактора кода и диаграмм.
      path: "/arch/:slug?/:tab?",
      name: "Arch",
      component: () => import("../views/ArchView.vue"),
      meta: { calm: true },
    },
    {
      path: "/japanese",
      name: "Japanese",
      component: () => import("../views/JapaneseView.vue"),
    },
    {
      path: "/arabic",
      name: "Arabic",
      component: () => import("../views/ArabicView.vue"),
    },
    {
      // Экран сессии для телефона: отдельная раскладка, не адаптив.
      path: "/arabic/today",
      name: "ArabicToday",
      component: () => import("../views/ArabicTodayView.vue"),
    },
    {
      // Блокеры всех задач и карточек в одном списке — и когда о них напомнит бот.
      path: "/blockers",
      name: "Blockers",
      component: () => import("../views/BlockersView.vue"),
    },
    {
      // Экран сессии для телефона: отдельная раскладка, не адаптив.
      path: "/japanese/today",
      name: "JapaneseToday",
      component: () => import("../views/JapaneseTodayView.vue"),
    },
    {
      path: "/resume",
      name: "Resume",
      component: () => import("../views/ResumeView.vue"),
    },
    {
      // Мобильная раскладка: плановые строки по дедлайну. Не адаптив.
      path: "/resume/today",
      name: "ResumeToday",
      component: () => import("../views/ResumeTodayView.vue"),
    },
    {
      path: "/resume/library",
      name: "ResumeLibrary",
      component: () => import("../views/ResumeLibraryView.vue"),
    },
    {
      path: "/resume/vacancies",
      name: "ResumeVacancies",
      component: () => import("../views/ResumeVacanciesView.vue"),
    },
    {
      path: "/resume/:id",
      name: "ResumeEditor",
      component: () => import("../views/ResumeEditorView.vue"),
    },
    {
      // PDF печатает браузер: превью и печать — один и тот же компонент.
      path: "/resume/:id/print",
      name: "ResumePrint",
      component: () => import("../views/ResumePrintView.vue"),
    },
    {
      path: "/surveys",
      name: "Surveys",
      component: () => import("../views/SurveysView.vue"),
    },
    {
      path: "/surveys/:id",
      name: "SurveyEditor",
      component: () => import("../views/SurveyEditorView.vue"),
    },
    {
      // Опрос по ссылке: отвечают без входа. calm — без листопада и погоды:
      // человек видит приложение впервые, и листья поверх вариантов ответа
      // ему только мешают.
      path: "/poll/:token",
      name: "PublicSurvey",
      component: () => import("../views/PublicSurveyView.vue"),
      meta: { public: true, calm: true },
    },
    {
      path: "/mentor",
      name: "Mentor",
      component: () => import("../views/MentorView.vue"),
    },
    {
      // «N» по секретной ссылке — наставнику и ученику, без входа. Своя
      // светлая страница, поэтому calm: листопад над кнопками отметок мешает.
      path: "/n/:token",
      name: "MentorWay",
      component: () => import("../views/MentorWayView.vue"),
      meta: { public: true, calm: true },
    },
    {
      // Та же страница на своём домене: hinodemideast.ru/<токен>. Токен —
      // только hex, поэтому с разделами вида /budget не путается.
      path: "/:token([0-9a-f]{16,64})",
      name: "MentorWayShort",
      component: () => import("../views/MentorWayView.vue"),
      meta: { public: true, calm: true },
    },
    {
      // Гостевой доступ по ссылке — вход в приложение не нужен.
      path: "/travel/shared/:token",
      name: "SharedTrip",
      component: () => import("../views/travel/PublicTripView.vue"),
      meta: { public: true },
    },
  ],
});

// Navigation guard
const isWayHost = window.location.hostname === WAY_HOST || window.location.hostname === `www.${WAY_HOST}`;
router.beforeEach((to, from, next) => {
  // Свой домен — только под страницу «N»: всё прочее (вход, главная, разделы)
  // там не открывается, а показывает «ссылка не открывается».
  if (isWayHost && to.name !== "MentorWayShort" && to.name !== "MentorWay") {
    next({ name: "MentorWay", params: { token: "-" } });
    return;
  }
  const isAuth = localStorage.getItem("token");
  // Гостевые страницы открываются по ссылке, без входа в приложение.
  if (to.meta?.public) {
    next();
  } else if (to.path !== "/login" && !isAuth) {
    next("/login");
  } else if (to.path === "/login" && isAuth) {
    next("/");
  } else if (!routeAllowed(to.path)) {
    // Выключенный в админке раздел закрыт целиком, а не только спрятан:
    // ссылка из закладок или из старого сообщения бота ведёт на главную.
    // Пока настройки не загрузились, страж пропускает — прятать разделы
    // из-за неотвеченного запроса хуже, чем показать лишнее.
    next("/");
  } else {
    next();
  }
});

export default router;
