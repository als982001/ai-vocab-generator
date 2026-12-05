import { createContext, useContext, useEffect, useState } from "react";

import type { User } from "@supabase/supabase-js";
import { supabase } from "~/services/supabase";

// global: 이 사용자의 모든 기기 세션 종료 (로그아웃 버튼)
// local: 이 브라우저 세션만 종료, 다른 기기 세션은 유지 (분석 중 auth 오류 시 자동 로그아웃)
// 두 scope 모두 서버 /logout을 호출하며, 네트워크 오류로 실패하면 로컬 세션이 남는다 (docs/known-issues.md)
type SignOutScope = "global" | "local";

interface IAuthContext {
  user: User | null;
  isLoading: boolean;
  signInWithGoogle: () => Promise<void>;
  signOut: (options?: { scope?: SignOutScope }) => Promise<void>;
}

const AuthContext = createContext<IAuthContext | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        setUser(session?.user ?? null);
      })
      .catch((error) => {
        console.error("Failed to get session:", error);
        setUser(null);
      })
      .finally(() => {
        setIsLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signInWithGoogle = async () => {
    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: window.location.origin,
      },
    });
  };

  const signOut = async ({
    scope = "global",
  }: { scope?: SignOutScope } = {}) => {
    const { error } = await supabase.auth.signOut({ scope });

    if (error) console.error("Sign out failed:", error);
  };

  return (
    <AuthContext.Provider
      value={{ user, isLoading, signInWithGoogle, signOut }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  return context;
}
