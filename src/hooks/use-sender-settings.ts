import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

/** The signed-in user's sender settings (shown in every campaign footer). */
export function useSenderSettings() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["user_settings", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_settings")
        .select("sender_name, postal_address")
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return data ?? { sender_name: null, postal_address: null };
    },
  });
}
