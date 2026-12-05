import { createContext, useContext, useEffect, useState } from "react";

import type { User } from "@supabase/supabase-js";
import { supabase } from "~/services/supabase";

// global: 서버 세션까지 종료 (로그아웃 버튼)
// local: 이 브라우저 세션만 지움. 서버에 묻지 않아서 네트워크 오류로 로그인 상태에 갇히지 않는다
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
