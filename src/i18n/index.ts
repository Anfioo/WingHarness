import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import en from "./locales/en.json";
import zh from "./locales/zh.json";
import gitRepoEn from "./locales/git-repo/en";
import gitRepoZh from "./locales/git-repo/zh";
import apiClientEn from "./locales/api-client/en";
import apiClientZh from "./locales/api-client/zh";
import svnWorkspaceEn from "./locales/svn-workspace/en";
import svnWorkspaceZh from "./locales/svn-workspace/zh";
import clashEn from "./locales/clash/en";
import clashZh from "./locales/clash/zh";
import systoolsEn from "./locales/systools/en";
import systoolsZh from "./locales/systools/zh";
import mdEditorEn from "./locales/md-editor/en";
import mdEditorZh from "./locales/md-editor/zh";
import runtimeEn from "./locales/runtime/en";
import runtimeZh from "./locales/runtime/zh";
import moinEn from "./locales/moin/en";
import moinZh from "./locales/moin/zh";
import miseEn from "./locales/mise/en";
import miseZh from "./locales/mise/zh";
import spacePreviewEn from "./locales/space-preview/en";
import spacePreviewZh from "./locales/space-preview/zh";
import scoopEn from "./locales/scoop/en";
import scoopZh from "./locales/scoop/zh";
import codegEn from "./locales/codeg/en";
import codegZh from "./locales/codeg/zh";
import oneMailEn from "./locales/one-mail/en";
import oneMailZh from "./locales/one-mail/zh";
import taskManagerEn from "./locales/task-manager/en";
import taskManagerZh from "./locales/task-manager/zh";
import vaultEn from "./locales/vault/en";
import vaultZh from "./locales/vault/zh";
import backupEn from "./locales/backup/en";
import backupZh from "./locales/backup/zh";
import archiveEn from "./locales/archive/en";
import archiveZh from "./locales/archive/zh";
import autostartEn from "./locales/autostart/en";
import autostartZh from "./locales/autostart/zh";
import agentSyncEn from "./locales/agent-sync/en";
import agentSyncZh from "./locales/agent-sync/zh";
import ccSwitchEn from "./locales/cc-switch/en";
import ccSwitchZh from "./locales/cc-switch/zh";
import browserEn from "./locales/browser/en";
import browserZh from "./locales/browser/zh";

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        translation: {
          ...en,
          gitRepo: { ...en.gitRepo, ...gitRepoEn },
          apiClient: apiClientEn,
          svnWorkspace: svnWorkspaceEn,
          clash: clashEn,
          systools: systoolsEn,
          mdEditor: mdEditorEn,
          runtime: runtimeEn,
          moin: moinEn,
          mise: miseEn,
          spacePreview: spacePreviewEn,
          scoop: scoopEn,
          codeg: codegEn,
          oneMail: oneMailEn,
          taskManager: taskManagerEn,
          vault: vaultEn,
          backup: backupEn,
          archive: archiveEn,
          autostart: autostartEn,
          "agent-sync": agentSyncEn,
          "cc-switch": ccSwitchEn,
          browser: browserEn,
        },
      },
      zh: {
        translation: {
          ...zh,
          gitRepo: { ...zh.gitRepo, ...gitRepoZh },
          apiClient: apiClientZh,
          svnWorkspace: svnWorkspaceZh,
          clash: clashZh,
          systools: systoolsZh,
          mdEditor: mdEditorZh,
          runtime: runtimeZh,
          moin: moinZh,
          mise: miseZh,
          spacePreview: spacePreviewZh,
          scoop: scoopZh,
          codeg: codegZh,
          oneMail: oneMailZh,
          taskManager: taskManagerZh,
          vault: vaultZh,
          backup: backupZh,
          archive: archiveZh,
          autostart: autostartZh,
          "agent-sync": agentSyncZh,
          "cc-switch": ccSwitchZh,
          browser: browserZh,
        },
      },
    },
    fallbackLng: "en",
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ["localStorage", "navigator"],
      caches: ["localStorage"],
    },
  });

export default i18n;
