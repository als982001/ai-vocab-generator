import { Link, useLocation } from "react-router";

import { CloudUpload, History, LogOut } from "lucide-react";
import { useAuth } from "~/contexts/AuthContext";
import type { IDisplayOptions, Language, WordLevel } from "~/types";
import { LANGUAGES, LANGUAGE_CONFIG } from "~/utils/language";
import { getValidAvatarUrl } from "~/utils/url";

interface ISidebarProps {
  language: Language;
  onLanguageChange?: (language: Language) => void; // 전달된 경우에만 언어 셀렉트 노출
  isLanguageLocked?: boolean;
  selectedLevels: WordLevel[];
  onLevelToggle: (level: WordLevel) => void;
  displayOptions: IDisplayOptions;
  showLevelOptions?: boolean;
  onDisplayOptionsChange: (options: IDisplayOptions) => void;
  className?: string;
}

export function Sidebar({
  language,
  onLanguageChange,
  isLanguageLocked = false,
  selectedLevels,
  onLevelToggle,
  displayOptions,
  showLevelOptions = true,
  onDisplayOptionsChange,
  className = "",
}: ISidebarProps) {
  const { user, signOut } = useAuth();
  const location = useLocation();

  const { pathname } = location;

  const languageConfig = LANGUAGE_CONFIG[language];

  return (
    <aside
      className={`w-72 h-full bg-surface-dark overflow-y-auto shrink-0 border-r border-border-color flex flex-col ${className}`}
    >
      <div className="p-6 pb-2">
        <div className="flex flex-col h-[57px]">
          <h1 className="text-2xl font-bold leading-normal tracking-tight">
            Snap Voca
          </h1>
          <p className="text-text-secondary text-sm font-normal leading-normal">
            Vocab Generator
          </p>
        </div>
      </div>
      <div className="flex flex-col p-4 gap-2">
        <Link to="/">
          <div
            className={`flex items-center gap-3 cursor-pointer h-12 px-4 py-3 rounded-full transition-all ${
              pathname === "/"
                ? "bg-surface-highlight"
                : "hover:bg-surface-highlight/50 hover:scale-[1.02] group"
            }`}
          >
            <CloudUpload
              className={`w-5 h-5 ${
                pathname === "/"
                  ? "text-text-primary"
                  : "text-text-secondary group-hover:text-text-primary"
              }`}
            />
            <p
              className={`leading-normal font-bold text-sm ${
                pathname === "/"
                  ? "text-text-primary"
                  : "text-text-secondary group-hover:text-text-primary"
              }`}
            >
              Upload
            </p>
          </div>
        </Link>
        <Link to="/history">
          <div
            className={`flex items-center gap-3 cursor-pointer h-12 px-4 py-3 rounded-full transition-all ${
              pathname === "/history"
                ? "bg-surface-highlight"
                : "hover:bg-surface-highlight/50 hover:scale-[1.02] group"
            }`}
          >
            <History
              className={`w-5 h-5 ${
                pathname === "/history"
                  ? "text-text-primary"
                  : "text-text-secondary group-hover:text-text-primary"
              }`}
            />
            <p
              className={`leading-normal font-bold text-sm ${
                pathname === "/history"
                  ? "text-text-primary"
                  : "text-text-secondary group-hover:text-text-primary"
              }`}
            >
              History
            </p>
          </div>
        </Link>
      </div>
      <div className="h-px w-full bg-border-color my-2"></div>

      {onLanguageChange && (
        <div className="p-4 pb-0">
          <h3 className="text-text-secondary tracking-wide uppercase font-bold text-xs leading-4 px-2 mb-4">
            Language
          </h3>
          <div className="px-2">
            <select
              value={language}
              aria-label="추출 언어"
              onChange={(e) => onLanguageChange(e.target.value as Language)}
              disabled={isLanguageLocked}
              className="w-full h-10 px-3 bg-white border border-border-color rounded-xl text-sm font-bold text-text-primary cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {LANGUAGES.map((languageOption) => (
                <option key={languageOption} value={languageOption}>
                  {LANGUAGE_CONFIG[languageOption].label}
                </option>
              ))}
            </select>
            {isLanguageLocked && (
              <p className="mt-2 text-text-secondary text-xs leading-4">
                파일을 제거하면 언어를 변경할 수 있어요
              </p>
            )}
          </div>
        </div>
      )}

      {showLevelOptions && (
        <div className="p-4">
          <h3
            className="text-text-secondary tracking-wide uppercase font-bold text-xs leading-4 px-2 mb-4"
            title={languageConfig.levelTooltip}
          >
            {languageConfig.levelTitle}
          </h3>
          <div className="flex flex-wrap gap-2 px-2">
            {languageConfig.levels.map((level) => (
              <button
                key={level}
                onClick={() => onLevelToggle(level)}
                className={`px-4 rounded-full flex items-center justify-center h-8 border transition-colors ${
                  selectedLevels.includes(level)
                    ? "bg-primary text-white border-primary"
                    : "bg-surface-highlight text-black border-transparent hover:bg-primary hover:text-white hover:border-primary"
                }`}
              >
                <p className="leading-normal font-bold text-xs">{level}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="px-4 py-2 flex flex-col gap-3">
        <h3 className="text-text-secondary tracking-wide uppercase font-bold text-xs leading-4 px-2 mb-2">
          Display Options
        </h3>
        {languageConfig.displayOptions.map(({ key, label }) => (
          <div
            key={key}
            className="p-3 border border-border-color flex bg-white rounded-xl gap-4 justify-between items-center"
          >
            <div className="flex flex-col">
              <p className="text-text-primary font-bold text-sm leading-5">
                {label}
              </p>
            </div>
            <div
              className={`w-10 h-6 flex items-center p-0.5 rounded-full cursor-pointer ${
                displayOptions[key] ? "bg-primary" : "bg-surface-highlight"
              }`}
              onClick={() => {
                onDisplayOptionsChange({
                  ...displayOptions,
                  [key]: !displayOptions[key],
                });
              }}
            >
              <div
                className={`w-5 h-5 bg-white rounded-full border border-gray-200 shadow-sm transition-transform duration-200 ease ${
                  displayOptions[key] ? "translate-x-4" : "translate-x-0"
                }`}
              ></div>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-auto p-4">
        <div className="p-3 bg-white border border-border-color flex gap-3 items-center rounded-xl">
          <img
            src={getValidAvatarUrl(user?.user_metadata.avatar_url) ?? ""}
            alt="프로필"
            className="w-10 h-10 rounded-full"
            referrerPolicy="no-referrer"
          />
          <div className="flex flex-col flex-1 min-w-0">
            <p className="text-text-primary font-bold text-sm leading-5 truncate">
              {user?.user_metadata.full_name}
            </p>
            <p className="text-text-secondary text-xs leading-4 truncate">
              {user?.email}
            </p>
          </div>
          <button
            type="button"
            onClick={() => signOut()}
            className="text-text-secondary hover:text-text-primary transition-colors shrink-0"
            title="로그아웃"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
