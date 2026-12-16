import { useLayoutEffect, useRef, useState, type RefObject, type WheelEvent } from 'react';

// As in T3 Code's timelineScrollTarget: a wheel over a tool's output can be scrolling that box, not the chat.
function scrollsChat({ currentTarget, target, deltaY, ctrlKey }: WheelEvent) {
  if (ctrlKey || deltaY >= 0 || currentTarget.scrollTop <= 0 || !(target instanceof Element) || !currentTarget.contains(target)) return false;
  for (let box: Element | null = target; box && box !== currentTarget; box = box.parentElement) {
    const style = getComputedStyle(box);
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && (box.scrollTop > 0 || style.overscrollBehaviorY !== 'auto')) return false;
  }
  return true;
}

/** Follow the chat as it grows, until the reader scrolls away. A wheel gesture releases it before the browser even
 * reports the new position. Only coming back to the end, pressing Scroll to end or sending a message resumes it. */
export function useTimelineScroll(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, first: number | undefined, sent: number | undefined) {
  const following = useRef(true), top = useRef(0), height = useRef(0);
  const [away, setAway] = useState(false);

  // An older page went in above: stay on the message you were reading.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && !following.current) element.scrollTop += element.scrollHeight - height.current;
  }, [scroller, first]);

  useLayoutEffect(() => {
    if (sent === undefined || !scroller.current) return;
    following.current = true;
    setAway(false);
    scroller.current.scrollTop = scroller.current.scrollHeight;
    top.current = scroller.current.scrollTop;
  }, [scroller, sent]);

  // The first measurement, then only real size changes (reply, image, composer), never unrelated renders.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !content.current) return;
    const observer = new ResizeObserver(() => {
      height.current = element.scrollHeight;
      if (!following.current) return;
      element.scrollTop = height.current;
      top.current = element.scrollTop;
    });
    observer.observe(content.current);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller, content]);

  const wheel = (event: WheelEvent) => {
    if (following.current && scrollsChat(event)) following.current = false;
  };
  const scrolled = (element: HTMLElement) => {
    // Also catch the scrollbar, keys and Find. Growth alone increases the gap without moving the reader up.
    const { scrollHeight, clientHeight, scrollTop } = element;
    const end = scrollHeight - clientHeight - scrollTop < 1;
    if (scrollTop !== top.current && (end || scrollTop < top.current)) following.current = end;
    top.current = scrollTop;
    setAway(!following.current);
  };
  const toEnd = () => {
    following.current = true;
    setAway(false);
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  return { following, away, wheel, scrolled, toEnd };
}
