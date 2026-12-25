import { useEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/** A new page starts at the top. Going back does not: the browser puts you where you were. */
export function ScrollToTop() {
    const { pathname } = useLocation();
    const navigation = useNavigationType();

    useEffect(() => {
        if (navigation !== "POP") window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    }, [pathname, navigation]);

    return null;
}
