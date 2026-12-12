import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, FileCheck2, MessagesSquare } from "lucide-react";
import type { V55RoomLink } from "@botcamp/contracts";
import { v55Api } from "../api.js";
import { phases } from "./OpportunityKit.js";

const collapsedLimit = 5;

export function CollaborationLinks({ onOpen, results = false }: {
  onOpen: (projectId: string) => void;
  results?: boolean;
}) {
  const [rooms, setRooms] = useState<V55RoomLink[]>([]);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let mounted = true;
    let running = false;
    const refresh = async () => {
      if (running || document.hidden) return;
      running = true;
      try {
        const links = await v55Api.links();
        if (mounted) setRooms(links);
      } catch {
        if (mounted) setRooms([]);
      } finally {
        running = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 20000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const list = rooms.filter(r => !results || r.phase === "delivered" || r.phase === "review")
    .sort((a, b) => Number(b.needsAction) - Number(a.needsAction));
  if (!list.length) return null;
  return <section className="bc-project-links" aria-label={results ? "共同成果" : "合作群"}>
    <h3>{results ? "共同成果" : "合作群"} · {list.length}</h3>
    {(expanded ? list : list.slice(0, collapsedLimit)).map(room => <button type="button" key={room.id} onClick={() => onOpen(room.id)}>
      {results ? <FileCheck2 size={16} /> : <MessagesSquare size={16} />}
      <span><strong>{room.title}</strong><small>{room.peerName} · {room.needsAction ? "待你处理" : phases[room.phase]}</small></span>
      <ChevronRight size={15} />
    </button>)}
    {list.length > collapsedLimit && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      <span>{expanded ? "收起" : `查看全部（共 ${list.length} 项）`}</span>
    </button>}
  </section>;
}
