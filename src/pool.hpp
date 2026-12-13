#pragma once
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

class Pool {
    std::mutex lock;
    std::condition_variable ready;
    std::deque<std::function<void()>> work;
    std::vector<std::jthread> threads;
    bool closed{};
    size_t maxQueue;
public:
    Pool(unsigned workers, size_t capacity) : maxQueue(capacity) {
        for (unsigned index = 0; index < workers; ++index) threads.emplace_back([this] {
            for (;;) {
                std::function<void()> job;
                {
                    std::unique_lock guard(lock);
                    ready.wait(guard, [this] { return closed || !work.empty(); });
                    if (closed) return;
                    job = std::move(work.front());
                    work.pop_front();
                }
                job();
            }
        });
    }
    bool push(std::function<void()> job) {
        std::lock_guard guard(lock);
        if (closed || work.size() >= maxQueue) return false;
        work.push_back(std::move(job));
        ready.notify_one();
        return true;
    }
    ~Pool() {
        {
            std::lock_guard guard(lock);
            closed = true;
            work.clear();
        }
        ready.notify_all();
        threads.clear();
    }
};
